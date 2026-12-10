import {afterEach,beforeEach,expect,test} from "bun:test";
import {createHash,randomBytes} from "node:crypto";
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {Hono} from "hono";
import {httpInbox} from "../src/http-inbox.mjs";
import {openStore} from "../src/store.mjs";
import {startWorkbench} from "../src/web-server.mjs";
import {createWebDispatch} from "../src/web-dispatch.mjs";

const token=randomBytes(32).toString("base64url");
const key={source:"im",sha256:createHash("sha256").update(token).digest("hex")};
const event={version:1,source:"im",space:"group",thread:"case",eventId:"e1",
  actor:{kind:"person",id:"operator"},kind:"request",text:"Investigate"};
const channel={source:"im",project:"shop",spaces:["group"],actors:["operator"]};
let root,store,file,app,wakes,failWake;
const run=(op,p={})=>store.run(op,p);
function policy(wake,scope={scope:"project",project:"shop"}) {
  const change={...scope,patch:{wake,workspace:"current"}};
  const preview=run("policy.preview",change);
  run("policy.apply",{...change,expectedVersion:preview.version,expectedImpact:preview.impact});
}
function init(patch={},headers={}) {
  return {method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",...headers},
    body:JSON.stringify({...event,...patch})};
}
const post=(...args)=>app.request("/inbox",init(...args));
const send=async patch=>(await post(patch)).json();
function mount() {
  app=new Hono();
  app.post("/inbox",httpInbox({store,wake:async()=>{
    wakes++;
    if(failWake) throw Error("spawn failed");
  }}));
}
beforeEach(()=>{
  root=mkdtempSync(join(tmpdir(),"osa-http-"));
  store=openStore(join(root,"state"));
  file=join(store.home,"http-inbox.json");
  mkdirSync(join(root,"repo"));
  run("project",{name:"shop",root:join(root,"repo")});
  run("listener.register",channel);
  policy("manual");
  writeFileSync(file,JSON.stringify([key]));
  wakes=0;failWake=false;
  mount();
});
afterEach(()=>{
  store.close();
  rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
});

test("HTTP credentials are opt-in, revocable, source-bound and independent of browser login",async()=>{
  const assets=join(root,"web");
  mkdirSync(assets);writeFileSync(join(assets,"index.html"),"test");
  const web=await startWorkbench({store,assets,entry:resolve("bin/osa.mjs"),command:[process.execPath]});
  const submit=(patch,headers)=>fetch(web.origin+"/inbox",init(patch,headers));
  try {
    rmSync(file);
    expect((await submit()).status).toBe(404);
    writeFileSync(file,JSON.stringify([key,key]));
    expect((await submit()).status).toBe(503);
    writeFileSync(file,JSON.stringify([key]));
    expect((await submit({},{Authorization:""})).status).toBe(401);
    expect((await submit({},{Origin:web.origin})).status).toBe(403);
    expect((await submit({source:"other"})).status).toBe(403);
    expect((await submit({},{Host:"example.invalid"})).status).toBe(403);
    expect((await submit({},{"Content-Type":"text/plain"})).status).toBe(415);
    expect((await submit({actor:{kind:"person",id:"stranger"}})).status).toBe(403);
    expect((await submit({space:"outside"})).status).toBe(400);
    expect((await submit({kind:"resume"})).status).toBe(400);
    expect((await submit({text:"x".repeat(70000)})).status).toBe(400);
    expect(run("list")).toHaveLength(0);
    const retries=await Promise.all(Array.from({length:12},async()=>{
      const response=await submit({eventId:"valid"});
      expect(response.status).toBe(200);
      return response.json();
    }));
    expect(new Set(retries.map(r=>r.receiptId)).size).toBe(1);
    expect(retries.filter(r=>!r.duplicate)).toHaveLength(1);
    expect((await fetch(web.origin+"/api/board",{headers:init().headers})).status).toBe(401);
    writeFileSync(file,"[]");
    expect((await submit({eventId:"valid"})).status).toBe(401);
  } finally {await web.close();}
});

test("revocation during upload takes effect before the ticket transaction",async()=>{
  const request=init();
  let stream;
  const body=new ReadableStream({start(controller){stream=controller;}});
  const pending=app.request("/inbox",{...request,body});
  writeFileSync(file,"[]");
  stream.enqueue(new TextEncoder().encode(request.body));
  stream.close();
  expect((await pending).status).toBe(401);
  expect(run("list")).toHaveLength(0);
});

test("concurrent retries and a reopened database retain one receipt and one queued action",async()=>{
  const results=await Promise.all(Array.from({length:12},()=>send()));
  expect(new Set(results.map(r=>r.receiptId)).size).toBe(1);
  expect(results.filter(r=>!r.duplicate)).toHaveLength(1);
  const {receiptId,id}=results[0];
  store.close();store=openStore(join(root,"state"));mount();
  expect(await send()).toMatchObject({receiptId,id,duplicate:true});
  expect((await post({text:"different"})).status).toBe(409);
  expect(run("list")).toHaveLength(1);
  expect(run("show",{id}).pending).toHaveLength(1);
  expect(run("dispatch.jobs")).toHaveLength(0);
  expect(wakes).toBe(0);
});

test("explicit wake survives a failed spawn, retries only that action and checks policy again at reservation",async()=>{
  policy("explicit");failWake=true;
  const failed=await post();
  expect(failed.status).toBe(503);
  const {id,receiptId}=await failed.json();
  expect(run("dispatch.jobs").map(t=>t.id)).toEqual([id]);
  store.close();store=openStore(join(root,"state"));mount();failWake=false;
  expect(await send()).toMatchObject({id,receiptId,duplicate:true});
  await send();
  expect(wakes).toBe(2);
  const launcher={kind:"launcher",pid:process.pid,background:true,lease:"free"};
  policy("manual",{scope:"ticket",id});
  expect(run("dispatch.jobs")).toHaveLength(0);
  expect(()=>store.run("reserve",{id},launcher)).toThrow();
});

test("Gateway startup sees pending explicit work and revoking the source cancels dispatch and project grants",async()=>{
  policy("explicit");
  run("project.settings",{project:"shop",permissions:{
    write:"worktree",commands:{check:{executable:process.execPath,args:["--version"]}},
  }});
  const {id}=await send();
  expect(run("show",{id}).access.commands).toHaveProperty("check");
  store.close();store=openStore(join(root,"state"));
  let recovered=0;
  const dispatch=createWebDispatch({store,wake:async()=>{recovered++;}});
  try {
    dispatch.start();
    await Bun.sleep(10);
    expect(recovered).toBe(1);
  } finally {await dispatch.close();}
  run("listener.register",{...channel,enabled:false});
  expect(run("dispatch.jobs")).toHaveLength(0);
  expect(run("show",{id})).toMatchObject({phase:"paused",writable:false,access:{write:"files",commands:{}}});
});

test("feedback for a bound delegated ticket retains its existing automatic dispatch and source boundary",async()=>{
  const {ids:[id]}=store.run("delegate",{project:"shop",requestId:"local",request:"Review",goals:["Review"]},
    {kind:"local",actor:"router",source:"model"});
  run("listener.bind",{id,source:"im",space:event.space,thread:event.thread});
  expect(await send({kind:"feedback",thread:"unbound",id,eventId:"wrong"})).toMatchObject({status:"clarify"});
  expect(wakes).toBe(0);
  expect(await send({kind:"feedback",id})).toMatchObject({status:"forwarded"});
  expect(await send({kind:"feedback",id})).toMatchObject({duplicate:true});
  expect(run("show",{id}).feedback).toHaveLength(1);
  expect(wakes).toBe(1);
});

test("answers match the live question, while pause, stale answers and ordinary feedback cannot grant wake",async()=>{
  policy("explicit");
  const {id}=await send();
  const question=run("ask",{id,text:"Which?"}).question.id;
  expect(await send({kind:"answer",eventId:"stale",question:"Q0"})).toMatchObject({status:"stale"});
  expect(await send({kind:"answer",eventId:"ok",question})).toMatchObject({status:"answered"});
  expect(wakes).toBe(2);
  expect(await send({kind:"pause",eventId:"hold"})).toMatchObject({status:"paused"});
  const hold=run("show",{id}).hold.id;
  await send({kind:"feedback",eventId:"f"});
  expect(run("show",{id}).hold.id).toBe(hold);
  expect(run("dispatch.jobs")).toHaveLength(0);
  run("resume",{id,hold});
  await send();
  expect(run("dispatch.jobs")).toHaveLength(0);
  expect(wakes).toBe(2);
});

test("a busy worker retains ownership, feedback queues once and an uncertain exit requires reconciliation",async()=>{
  policy("explicit");
  const {id}=await send();
  const launcher={kind:"launcher",pid:process.pid,background:true,lease:"free"};
  const {ticket,token}=store.run("reserve",{id},launcher);
  const worker={kind:"worker",launcher:process.pid,pid:process.pid,token,sid:"same",
    cwd:ticket.dir,file:join(root,"session")};
  store.run("bind",{id},{...worker,kind:"launch-child"});
  store.run("claim",{id},worker);
  const feedback={kind:"feedback",eventId:"follow"};
  expect(await send(feedback)).toMatchObject({status:"forwarded"});
  expect(await send(feedback)).toMatchObject({duplicate:true});
  expect(run("show",{id}).pending.map(row=>row.state)).toEqual(["running","queued"]);
  store.run("exit",{id,clean:false},{...launcher,token});
  await send({kind:"feedback",eventId:"uncertain"});
  const current=run("show",{id});
  expect(current.presence).toBe("unknown");
  expect(current.phase).toBe("check");
  expect(current.pending.map(row=>row.state)).toEqual(["check"]);
  expect(wakes).toBe(1);
});
