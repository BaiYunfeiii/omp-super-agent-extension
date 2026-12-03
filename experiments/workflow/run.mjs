import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTerminals } from "../terminal/fixture.mjs";

const scenario = process.argv.at(-1);
assert.ok(["normal","revoked","uncertain"].includes(scenario), "Pass modules path and normal, revoked or uncertain");
const calls = [];
function model() {
  const server = Bun.serve({
    hostname:"127.0.0.1",port:0,idleTimeout:60,
    async fetch(req) {
      if (!new URL(req.url).pathname.endsWith("/chat/completions")) return new Response(null,{status:404});
      const {messages} = await req.json();
      const last = messages.at(-1);
      const content = JSON.stringify(last.content);
      let delta, finish = "stop";
      if (last.role === "tool") {
        calls.push("report");
        if (scenario === "uncertain") {
          // Cut power after actual tool completion, before the model can report.
          return new Promise(resolve => req.signal.addEventListener("abort", () => resolve(new Response())));
        }
        delta = {content:JSON.stringify({summary:"Delivered full screen layout"})};
      } else if (content.includes("CHOICE full screen")) {
        if (!JSON.stringify(messages.slice(0,-1)).includes("Sidebar or full screen")) {
          calls.push("missing original history");
          return new Response("missing original history",{status:400});
        }
        calls.push("implement");
        delta = {tool_calls:[{index:0,id:"write1",type:"function",function:{
          name:"write",arguments:JSON.stringify({path:"layout.txt",content:"full screen"}),
        }}]};
        finish = "tool_calls";
      } else if (content.includes("ORDER choose layout")) {
        calls.push("ask");
        delta = {content:JSON.stringify({question:"Q1",text:"Sidebar or full screen?"})};
      } else {
        console.error("Unexpected fixture request",last.role,content.slice(0,350));
        calls.push("unexpected");
        return new Response("unexpected input",{status:400});
      }
      const chunk = (delta,finish_reason=null) => "data: "+JSON.stringify({
        id:"fixture",object:"chat.completion.chunk",created:1,model:"unused",choices:[{index:0,delta,finish_reason}],
      })+"\n\n";
      return new Response(chunk({role:"assistant"})+chunk(delta)+chunk({},finish)+"data: [DONE]\n\n",
        {headers:{"Content-Type":"text/event-stream"}});
    },
  });
  return {extension:join(import.meta.dir,"probe.ts"),origin:server.url.origin,dispose:()=>server.stop(true)};
}

await withTerminals(import.meta.path,model,async ({root,open}) => {
  const path = name => join(root,name);
  const read = name => existsSync(path(name)) ? readFileSync(path(name),"utf8") : "";
  const audit = () => read("audit").trim().split("\n").filter(Boolean);
  const artifact = "worker/layout.txt";
  let r = await open("router"), w;
  const originalRouter = r.initial.id;
  const db = new Database(path("work.sqlite"),{readonly:true});
  const ticket = () => db.query("SELECT * FROM ticket WHERE id='T1'").get();
  async function wait(label,check) {
    for (let i=0; i<250; i++) {
      if (check()) return;
      await Bun.sleep(80);
    }
    throw Error(label+" "+JSON.stringify({ticket:ticket(),calls,audit:audit(),terminal:w?.tail() ?? r.tail()}));
  }
  try {
    r.write("/order choose layout");
    await wait("order",()=>ticket()?.phase==="open");
    w = await open("worker");
    w.write("/take T1");
    await wait("persisted question",()=>ticket().phase==="waiting" && existsSync(w.initial.file)
      && readFileSync(w.initial.file,"utf8").includes("Sidebar or full screen"));
    const session = w.initial.id;
    assert.equal(ticket().worker,session);
    await r.close();
    w.write("sidebar");
    await wait("initial candidate",()=>ticket().candidate==="sidebar");
    w.write("full screen");
    await wait("candidate",()=>ticket().candidate==="full screen");
    assert.equal(ticket().phase,"waiting");
    assert.equal(ticket().choice,null);
    w.write("/confirm Q1.1");
    await wait("reject replaced candidate",()=>audit().includes("confirm-refused"));
    assert.equal(ticket().choice,null);
    w.write("/confirm Q1.2");
    await wait("commit",()=>ticket().phase==="queued");
    assert.deepEqual(calls,["ask"]);
    assert.deepEqual(audit(),["confirm-refused"]);
    await w.crash();
    console.log("PASS Router offline, direct input held until confirmation, crash after commit");
    r = await open("router");
    assert.notEqual(r.initial.id,originalRouter);
    if (scenario==="revoked") {
      r.write("/restrict");
      await wait("offline restriction",()=>ticket().writable===0);
    }
    writeFileSync(path("deliver"),"resume polling");
    w = await open("worker",session);
    if (scenario==="normal") {
      await wait("report",()=>ticket().phase==="review");
      assert.equal(ticket().report,"Delivered full screen layout");
      r.write("/acceptjob obsolete");
      await wait("stale review",()=>audit().includes("accept-refused"));
      assert.equal(ticket().phase,"review");
      r.write("/acceptjob "+ticket().digest);
      await wait("acceptance",()=>ticket().phase==="accepted" && audit().includes("accepted"));
    } else if (scenario==="revoked") {
      await wait("pause",()=>ticket().phase==="paused");
      assert.match(ticket().reason,/Authority changed/);
      r.write("/permit");
      await wait("later grant",()=>ticket().writable===1 && ticket().revision===3);
      assert.equal(ticket().phase,"paused");
    } else {
      await wait("write before report",()=>audit().includes("write-completed") && calls.includes("report"));
      assert.equal(ticket().phase,"writing");
    }
    await w.crash();
    w = await open("worker",session);
    if (scenario==="uncertain") {
      await wait("reconciliation",()=>ticket().phase==="check");
      assert.match(ticket().reason,/Inspect artifact/);
      assert.equal(ticket().report,null);
      r.write("/acceptjob obsolete");
      await wait("no automatic acceptance",()=>audit().includes("accept-refused"));
    }
    r.write("/statusjob");
    await wait("new Router view",()=>read("view.json").endsWith("}"));
    const view = JSON.parse(read("view.json"));
    assert.equal(view.phase,{normal:"accepted",revoked:"paused",uncertain:"check"}[scenario]);
    assert.equal(view.worker,session);
    assert.equal(view.choice,"full screen");
    assert.equal(view.source,"worker-terminal");
    assert.equal(view.id,"T1");
    assert.equal(view.approvedRevision,1);
    await w.close();
    await r.close();
    const written = scenario!=="revoked";
    assert.deepEqual(calls,written ? ["ask","implement","report"] : ["ask"]);
    assert.deepEqual(audit().filter(x=>x==="dispatch" || x.startsWith("write-")),
      written ? ["dispatch","write-admitted","write-completed"] : []);
    assert.equal(existsSync(path(artifact)),written);
    if (written) assert.equal(read(artifact).trim(),"full screen");
    if (scenario==="normal") assert.equal(view.observedDigest,view.digest);
    console.log("PASS",scenario,view.phase,"model requests",calls,"extension events",audit());
  } finally {
    db.close();
  }
});
