import {test} from "bun:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {basename,dirname,join,resolve} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {tmpdir} from "node:os";
import {pathToFileURL} from "node:url";
import {openStore} from "../src/store.mjs";
import {createWebDispatch} from "../src/web-dispatch.mjs";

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

test.skipIf(!existsSync(cli))("web route uses actual OMP and resumes persisted intake after controller restart",()=>fixture(async ({root,store})=>{
  let turns=0,wakes=0;
  const model=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(request) {
    const {messages,tools}=await request.json();
    assert.deepEqual(tools.map(item=>item.function.name),["osa_route"]);
    const last=messages.at(-1);
    assert.ok(!JSON.stringify(messages).includes("OSA_WEB_REQUEST_TOKEN"));
    let delta={content:"已受理"}, reason="stop";
    if(last.role==="user") {
      assert.match(JSON.stringify(last.content),/Compare two migration options/);
      turns++;
      delta={tool_calls:[{index:0,id:"delegate-fixture",type:"function",function:{name:"osa_route",
        arguments:JSON.stringify({action:"delegate",text:JSON.stringify({goals:["Compatibility","Cost"]})})}}]};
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
