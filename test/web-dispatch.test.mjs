import {test} from "bun:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {basename,dirname,join,resolve} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {tmpdir} from "node:os";
import {pathToFileURL} from "node:url";
import {openStore} from "../src/store.mjs";
import {mainRouterId,makeMain} from "../src/main-router.mjs";
import {bindRouter,createRouter,exitRouter,reserveRouter,routers} from "../src/routers.mjs";
import {claimRequest,completeRequest,failRequest,recoverQueue,retryRequest,retireIdle,touchRouter} from "../src/router-queue.mjs";
import {closeRouters} from "./close-routers.mjs";
import {recoverWorkers} from "../src/web-dispatch.mjs";

const repo=resolve(import.meta.dir,"..");
const entry=join(repo,"bin","osa.mjs");
const cli=join(repo,".runtime","node_modules","@oh-my-pi","pi-coding-agent","dist","cli.js");
async function fixture(run) {
  const base=resolve(tmpdir()), root=mkdtempSync(join(base,"osa-web-router-"));
  const store=openStore(join(root,"state"));
  try {
    const project=join(root,"project"); mkdirSync(project);
    store.run("project",{name:"fixture",root:project});
    await run({root,store});
  } finally {
    store.close();
    assert.equal(dirname(root),base);
    assert.ok(basename(root).startsWith("osa-web-router-"));
    rmSync(root,{recursive:true,force:true,maxRetries:40,retryDelay:100});
  }
}


function bind(store,id) {
  const {token,runId}=reserveRouter(store,id,{sid:null,previous:"",launcher:process.pid,lease:"free",pipe:"test",secret:"private"});
  const actor={token,pid:process.pid,launcher:process.pid,sid:randomUUID(),cwd:store.home,file:join(store.home,id+".jsonl")};
  bindRouter(store,id,actor);
  return {...actor,runId};
}
const request=()=>({requestId:randomUUID(),project:"fixture",request:"Compare two migration options"});

test("two connections share FIFO claims, capture the selected Router and commit exactly once",()=>fixture(({store})=>{
  const other=openStore(store.home);
  try {
    const id=mainRouterId(store),a=bind(store,id);
    const first=request(),second=request();
    assert.throws(()=>store.run("web.submit",{...first,goals:["bypass"]}));
    const receipt=store.run("web.submit",first);
    assert.equal(receipt.routerId,id);
    assert.deepEqual(other.run("web.submit",first),receipt);
    assert.throws(()=>other.run("web.submit",{...first,request:"Changed"}));
    store.run("web.submit",second);
    const next=createRouter(store,{name:"Next"}).id,b=bind(store,next);
    makeMain(store,next);
    assert.equal(store.run("web.submit",request()).routerId,next);
    const job=claimRequest(store,id,a);
    assert.equal(job.requestId,first.requestId);
    assert.equal(claimRequest(other,id,a),null);
    assert.equal(claimRequest(other,next,b).routerId,next);
    assert.throws(()=>completeRequest(other,id,a,{...job,token:"stale"},{goals:["x"]}));
    assert.deepEqual(store.run("list"),[]);
    const result=completeRequest(other,id,a,job,{goals:["Cost","Compatibility"]});
    assert.deepEqual(result,{ids:["T1","T2"],wake:true});
    assert.throws(()=>completeRequest(other,id,a,job,{goals:["again"]}));
    assert.deepEqual(store.run("web.submit",first).ids,result.ids);
    assert.deepEqual(routers(store).find(r=>r.id===id).tickets.sort(),result.ids);
    assert.equal(claimRequest(store,id,a).requestId,second.requestId);
    assert.ok(!JSON.stringify(store.run("web.list")).includes(job.token));
  } finally {other.close();}
}));

test("failure requires explicit retry, a stale completion cannot consume the retry",()=>fixture(({store})=>{
  const id=mainRouterId(store),a=bind(store,id),input=request();
  store.run("web.submit",input);
  const old=claimRequest(store,id,a);
  failRequest(store,id,a,old,"未完成");
  assert.equal(store.run("web.submit",input).status,"failed");
  retryRequest(store,input.requestId);
  const next=claimRequest(store,id,a);
  failRequest(store,id,a,old,"stale");
  assert.throws(()=>completeRequest(store,id,a,old,{goals:["old"]}));
  completeRequest(store,id,a,next,{goals:["new"]});
  assert.throws(()=>retryRequest(store,input.requestId));
  assert.equal(store.run("list")[0].goal,"new");
}));

test("a missed heartbeat fences the result but lets that claim yield to the next request",()=>fixture(({store})=>{
  const id=mainRouterId(store),a=bind(store,id),first=request(),second=request();
  store.run("web.submit",first);
  store.run("web.submit",second);
  const job=claimRequest(store,id,a);
  store.db.query("UPDATE router_runs SET seen='2000-01-01T00:00:00Z'").run();
  assert.throws(()=>completeRequest(store,id,a,job,{goals:["late"]}));
  failRequest(store,id,a,job,"expired");
  assert.equal(store.run("web.get",first).status,"check");
  store.db.query("UPDATE router_runs SET seen=?").run(new Date().toISOString());
  assert.equal(claimRequest(store,id,a).requestId,second.requestId);
  assert.equal(store.run("list").length,0);
}));

test("a crash after ticket commit leaves a recoverable wake without redoing the plan",()=>fixture(async({store})=>{
  const id=mainRouterId(store),a=bind(store,id),input=request();
  store.run("web.submit",input);
  completeRequest(store,id,a,claimRequest(store,id,a),{goals:["one"]});
  assert.ok(store.run("web.get",input).error);
  await recoverWorkers(store,process.execPath,async()=>{throw Error("unavailable");});
  assert.match(store.run("web.get",input).error,/未启动/);
  let wakes=0;
  await recoverWorkers(store,process.execPath,async()=>{wakes++;});
  assert.equal(wakes,1);
  assert.equal(store.run("web.get",input).error,undefined);
  assert.deepEqual(store.run("web.submit",input).ids,["T1"]);
  assert.equal(claimRequest(store,id,a),null);
}));

test("interrupted claims and old RPC outcomes require review, only untouched work migrates",()=>fixture(({store})=>{
  const id=mainRouterId(store),a=bind(store,id),input=request();
  store.run("web.submit",input);
  const old=claimRequest(store,id,a);
  exitRouter(store,id,a.token,false);
  for(const status of ["routing","queued"]) store.db.query(
    "INSERT INTO web_requests(request_id,project,request,status,launcher,lease_until) VALUES(?,?,?,?,?,?)"
  ).run(randomUUID(),"fixture",status,status,2000000000,0);
  recoverQueue(store);
  recoverQueue(store);
  assert.deepEqual(store.run("web.list").map(r=>r.status),["queued","check","check"]);
  assert.throws(()=>completeRequest(store,id,a,old,{goals:["stale"]}));
  assert.deepEqual(store.run("list"),[]);
}));

test("idle retirement respects attachment activity, queued work and the current generation",()=>fixture(({store})=>{
  const id=mainRouterId(store),a=bind(store,id);
  store.db.query("UPDATE router_runs SET started='2000-01-01T00:00:00Z'").run();
  touchRouter(store,a.runId);
  assert.equal(retireIdle(store,id,a),false);
  store.db.query("DELETE FROM router_activity").run();
  store.run("web.submit",request());
  assert.equal(retireIdle(store,id,a),false);
  const job=claimRequest(store,id,a);
  failRequest(store,id,a,job,"failed");
  store.db.query("UPDATE router_runs SET busy=0").run();
  store.db.query("DELETE FROM router_activity").run();
  assert.equal(retireIdle(store,id,a),true);
}));

function localModel(root,onRoute) {
  const model=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(request) {
    const {messages,tools=[]}=await request.json();
    const last=messages.at(-1);
    // Interactive OMP also predicts the next line in the terminal editor.
    const prediction=JSON.stringify(last.content).includes("<composer-prediction>");
    const worker=tools.some(item=>item.function.name==="osa_work");
    if(!worker && !prediction) assert.deepEqual(tools.map(item=>item.function.name),["osa_route"]);
    assert.ok(!JSON.stringify(messages).includes("OSA_WEB_REQUEST_TOKEN"));
    let delta={content:"已受理"}, reason="stop";
    if(prediction) delta={content:""};
    else if(worker && last.role==="user") {
      delta={tool_calls:[{index:0,id:"ask-fixture",type:"function",function:{name:"osa_work",
        arguments:JSON.stringify({action:"ask",text:"Which option?"})}}]};
      reason="tool_calls";
    } else if(last.role==="user") {
      assert.match(JSON.stringify(last.content),/Compare two migration options/);
      const goals=await onRoute();
      delta={tool_calls:[{index:0,id:"delegate-fixture",type:"function",function:{name:"osa_route",
        arguments:JSON.stringify({action:"delegate",text:JSON.stringify({goals})})}}]};
      reason="tool_calls";
    }
    const chunk=(value,finish_reason=null)=>"data: "+JSON.stringify({
      id:"fixture",object:"chat.completion.chunk",created:1,model:"local",
      choices:[{index:0,delta:value,finish_reason}],
    })+"\n\n";
    return new Response(chunk({role:"assistant"})+chunk(delta)+chunk({},reason)+"data: [DONE]\n\n",
      {headers:{"Content-Type":"text/event-stream"}});
  }});
  const profile=join(root,"profile"); mkdirSync(profile);
  writeFileSync(join(profile,"config.yml"),JSON.stringify({
    startup:{setupWizard:false,checkUpdate:false},update:{auto:false},
    modelRoles:{default:"fixture/local"},mcp:{shared:false,enableProjectConfig:false},
    task:{crossInstance:false},retry:{enabled:false},
  }));
  writeFileSync(join(profile,"models.yml"),JSON.stringify({providers:{fixture:{
    api:"openai-completions",baseUrl:model.url.origin+"/v1",apiKey:"fixture",
    models:[{id:"local",name:"Fixture",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
  }}}));
  const standalone=join(root,"omp.mjs");
  writeFileSync(standalone,`
    Object.assign(process.env,${JSON.stringify({
      HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root,
      PI_CODING_AGENT_DIR:profile,OMP_DAEMON_DIR:join(root,"daemon"),OMP_DAEMON_IDLE_EXIT_GRACE_MS:"250",
      PI_NOTIFICATIONS:"off",
    })});
    const fetchLocal=globalThis.fetch;
    globalThis.fetch=(input,init)=>{
      if(new URL(input.url??input).origin!==${JSON.stringify(model.url.origin)}) throw Error("Local fixture only");
      return fetchLocal(input,{...init,redirect:"error"});
    };
    process.argv[1]=${JSON.stringify(cli)};
    const {runCli}=await import(${JSON.stringify(pathToFileURL(cli).href)});
    await runCli(process.argv.slice(2));
  `);
  return {standalone,model};
}

test.skipIf(!existsSync(cli) || !existsSync(join(repo,"web-dist","index.html")))(
  "main Router survives Gateway SIGKILL, commits once and wakes the Worker without a browser",()=>fixture(async ({root,store})=>{
    let turns=0,allow=false,gateway,origin,cookie;
    const {standalone,model}=localModel(root,async()=>{
      turns++;
      while(!allow) await sleep(25);
      return ["Compatibility"];
    });
    const request={requestId:randomUUID(),project:"fixture",request:"Compare two migration options"};
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
      /^(path|pathext|systemroot|systemdrive|windir|comspec)$/i.test(key)));
    Object.assign(env,{OSA_HOME:store.home,OSA_OMP_CLI:standalone,PI_NOTIFICATIONS:"off",
      HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root});
    async function wait(check) {
      const deadline=Date.now()+35_000;
      while(Date.now()<deadline) {
        const value=check();
        if(value) return value;
        await sleep(100);
      }
      assert.fail("Main Router timed out "+JSON.stringify(store.run("web.list")));
    }
    async function call(path,body) {
      const response=await fetch(origin+path,{method:body?"POST":"GET",
        headers:{Origin:origin,Cookie:cookie,"Content-Type":"application/json"},body:body && JSON.stringify(body)});
      assert.ok(response.ok,path+" "+response.status);
      if(path==="/api/login") cookie=response.headers.get("set-cookie").split(";")[0];
      return response.json();
    }
    async function start() {
      gateway=Bun.spawn([process.execPath,entry,"web","--no-open"],{
        cwd:root,env,stdout:"pipe",stderr:"inherit",windowsHide:true,
      });
      const reader=gateway.stdout.getReader();
      let line="";
      while(!line.includes("\n")) {
        const {value,done}=await reader.read();
        assert.ok(!done,"Gateway exited before login");
        line+=Buffer.from(value).toString();
      }
      reader.releaseLock();
      const url=new URL(line.trim());
      origin=url.origin;
      cookie="";
      await call("/api/login",{token:new URLSearchParams(url.hash.slice(1)).get("token")});
    }
    async function kill() {
      if(!gateway) return;
      gateway.kill("SIGKILL");
      await gateway.exited;
      gateway=undefined;
    }
    try {
      await start();
      await call("/api/dispatch",request);
      await wait(()=>turns===1);
      const [active]=(await call("/api/board")).submissions;
      assert.equal(active.status,"routing");
      assert.ok(active.pid && Date.parse(active.started));
      assert.equal(active.token,undefined);
      const {launcher}=store.db.query("SELECT launcher FROM web_requests").get();
      assert.notEqual(launcher,gateway.pid);
      await kill();
      process.kill(active.pid,0);
      await start();
      assert.equal((await call("/api/dispatch",request)).status,"routing");
      assert.equal((await call("/api/board")).submissions[0].pid,active.pid);
      await kill();
      allow=true;
      await wait(()=>store.run("list").some(t=>t.question && t.presence==="offline"));
      await start();
      assert.deepEqual((await call("/api/dispatch",request)).ids,["T1"]);
      assert.equal(store.run("list").length,1);
      assert.equal(turns,1);
    } finally {
      allow=true;
      await kill();
      await closeRouters(store);
      model.stop(true);
      await sleep(4500); // Allow the detached dispatcher to reach its idle timeout.
    }
  }),90_000);
