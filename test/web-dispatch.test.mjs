import {test} from "bun:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {basename,dirname,join,resolve} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {tmpdir} from "node:os";
import {pathToFileURL} from "node:url";
import {openStore} from "../src/store.mjs";
import {createGatewayDispatch,createWebDispatch} from "../src/web-dispatch.mjs";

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

test("web receipts bind the original request and atomically capture its tickets",()=>fixture(({store})=>{
  const another=openStore(store.home);
  try {
    const request={requestId:randomUUID(),project:"fixture",request:"Compare two migration options"};
    assert.throws(()=>store.run("web.submit",{...request,goals:["Direct handoff"]}),/网页委托只接受/);
    const first=store.run("web.submit",request);
    assert.equal(first.status,"queued");
    assert.deepEqual(another.run("web.submit",request),first);
    assert.throws(()=>another.run("web.submit",{...request,request:"Different"}),/其他内容/);
    let claim=store.run("web.claim");
    assert.equal(another.run("web.claim"),null);
    const old={kind:"local",actor:"router",source:"model",web:{requestId:request.requestId,token:claim.token}};
    const claimed={requestId:request.requestId,token:claim.token};
    assert.equal(store.run("web.release",claimed).status,"queued");
    claim=another.run("web.claim");
    const expired={...old,web:{...old.web,token:claim.token}};
    store.db.query("UPDATE web_requests SET lease_until=0 WHERE request_id=?").run(request.requestId);
    claim=store.run("web.claim");
    const actor={...old,web:{...old.web,token:claim.token}};
    const delegation={...request,goals:["Risk comparison","Migration cost"]};
    assert.throws(()=>store.run("delegate",delegation,old),/派工已变更/);
    assert.throws(()=>store.run("delegate",delegation,expired),/派工已变更/);
    assert.throws(()=>store.run("delegate",{...delegation,request:"Different"},actor),/不匹配/);
    assert.throws(()=>store.run("delegate",delegation,{...actor,web:undefined}),/绑定的 Router/);
    assert.deepEqual(another.run("list"),[]);
    assert.deepEqual(store.run("delegate",delegation,actor).ids,["T1","T2"]);
    const receipt=another.run("web.submit",request);
    assert.deepEqual(receipt,{...request,status:"dispatched",ids:["T1","T2"]});
    assert.deepEqual(store.run("web.list"),[receipt]);
    assert.equal(another.run("web.claim"),null);
    assert.deepEqual(another.run("list").map(ticket=>ticket.delegation.request),[request.request,request.request]);
  } finally {
    another.close();
  }
}));

function localModel(root,onRoute) {
  const model=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(request) {
    const {messages,tools}=await request.json();
    const worker=tools.some(item=>item.function.name==="osa_work");
    if(!worker) assert.deepEqual(tools.map(item=>item.function.name),["osa_route"]);
    const last=messages.at(-1);
    assert.ok(!JSON.stringify(messages).includes("OSA_WEB_REQUEST_TOKEN"));
    let delta={content:"已受理"}, reason="stop";
    if(worker && last.role==="user") {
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

test.skipIf(!existsSync(cli))("web route uses actual OMP and resumes persisted intake after controller restart",()=>fixture(async ({root,store})=>{
  let turns=0,wakes=0;
  const {standalone,model}=localModel(root,()=>{turns++;return ["Compatibility","Cost"];});
  const wake=async()=>{wakes++;};
  const params={store,command:[process.execPath,standalone],entry,wake,pollMs:30,timeoutMs:25_000};
  const previous=createWebDispatch(params);
  const current=createWebDispatch(params);
  const request={requestId:randomUUID(),project:"fixture",request:"Compare two migration options"};
  try {
    assert.equal(previous.submit(request).status,"queued");
    await previous.close();
    assert.equal(current.get(request.requestId).status,"queued");
    current.start();
    assert.deepEqual(current.submit(request).ids,[]);
    const until=Date.now()+27_000;
    while(wakes===0 && Date.now()<until && current.get(request.requestId).status!=="failed") await sleep(50);
    assert.deepEqual(current.get(request.requestId),{...request,status:"dispatched",ids:["T1","T2"]});
    assert.equal(turns,1);
    assert.equal(wakes,1);
    assert.deepEqual(current.submit(request).ids,["T1","T2"]);
  } finally {
    await previous.close();
    await current.close();
    model.stop(true);
    await sleep(800);
  }
}),30_000);

test.skipIf(!existsSync(cli) || !existsSync(join(repo,"web-dist","index.html")))(
  "quick Router survives Gateway SIGKILL, commits once and wakes the Worker without a browser",()=>fixture(async ({root,store})=>{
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
      assert.fail("Quick Router timed out "+JSON.stringify(store.run("web.list")));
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
      model.stop(true);
      await sleep(4500); // Allow the detached dispatcher to reach its idle timeout.
    }
  }),90_000);

test("an expired detached Router cannot block or submit over a replacement",()=>fixture(async ({root,store})=>{
  const fake=join(root,"router.mjs"),first=join(root,"first"),done=join(root,"done");
  writeFileSync(fake,`
    import {existsSync,writeFileSync} from "node:fs";
    const first=${JSON.stringify(first)};
    if(!existsSync(first)) {
      writeFileSync(first,"started");
      const until=Date.now()+7000;
      while(!existsSync(${JSON.stringify(done)}) && Date.now()<until) await Bun.sleep(25);
    }
    process.exit(7);
  `);
  const dispatch=createGatewayDispatch({store,command:[process.execPath,fake],entry,pollMs:30});
  const request={requestId:randomUUID(),project:"fixture",request:"Recover a lost Router"};
  try {
    dispatch.submit(request);
    const until=Date.now()+6000;
    while(!existsSync(first) && Date.now()<until) await sleep(25);
    assert.ok(existsSync(first));
    const old=dispatch.get(request.requestId);
    const {token}=store.db.query("SELECT token FROM web_requests").get();
    store.db.exec("UPDATE web_requests SET lease_until=0");
    while(dispatch.get(request.requestId).status!=="failed" && Date.now()<until) await sleep(25);
    const next=dispatch.get(request.requestId);
    assert.equal(next.status,"failed");
    assert.ok(next.pid && next.pid!==old.pid);
    process.kill(old.pid,0);
    const actor={kind:"local",actor:"router",source:"model",web:{requestId:request.requestId,token}};
    assert.throws(()=>store.run("delegate",{...request,goals:["stale"]},actor),/派工已变更/);
    assert.deepEqual(store.run("list"),[]);
  } finally {
    writeFileSync(done,"exit");
    await dispatch.close();
    await sleep(350);
  }
}),12_000);

test("a failed Router exposes a fixed explanation and leaves no tickets",()=>fixture(async ({root,store})=>{
  const fake=join(root,"failed-router.mjs");
  writeFileSync(fake,'console.error("private-provider-error-fixture"); process.exitCode=7;');
  const dispatch=createWebDispatch({store,command:[process.execPath,fake],entry,pollMs:20,timeoutMs:5000});
  const request={requestId:randomUUID(),project:"fixture",request:"Investigate a startup error"};
  try {
    dispatch.submit(request);
    const until=Date.now()+7000;
    while(dispatch.get(request.requestId).status!=="failed" && Date.now()<until) await sleep(30);
    const result=dispatch.get(request.requestId);
    assert.equal(result.status,"failed");
    assert.match(result.error,/OMP Router/);
    assert.doesNotMatch(JSON.stringify(result),/private-provider-error-fixture/);
    assert.deepEqual(dispatch.submit(request),result);
    assert.deepEqual(store.run("list"),[]);
  } finally {
    await dispatch.close();
  }
}),10_000);
