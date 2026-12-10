// Real automatic PTY Workers and a loopback-only model. No account or existing
// ticket is used. Run with the repository Bun after installing the OMP runtime.
import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {openStore} from "../src/store.mjs";
import {ticketData} from "../src/workbench-data.mjs";

const repo=resolve(import.meta.dir,".."),base=resolve(tmpdir());
const root=mkdtempSync(join(base,"osa-report-retry-")),home=join(root,"state");
const profile=join(root,"profile"),wrapper=join(root,"omp.mjs");
const cli=join(repo,".runtime/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js");
const store=openStore(home);
const json=(file,value)=>writeFileSync(file,JSON.stringify(value));
const cases=["STOP_REPORT_LOOP","CORRECT_REPORT","THREE_ARRAYS"];
const calls=new Map(cases.map(name=>[name,[]]));
const detailed=JSON.stringify({summary:"Detailed draft. Evidence A, alternatives B and C, caveat D.",
  checks:["Inspected fixture","No live service tested"],files:[],addressed:[]});
const malformed='{"summary":"Incomplete second draft","checks":';
const corrected={summary:"Corrected delivery",checks:"Inspected fixture. No live service tested.",files:[],addressed:[]};
const invalid=JSON.stringify({summary:"Short third draft",checks:[],files:[],addressed:[]});

function stream(delta,finish="stop") {
  const chunk=(delta,finish_reason=null)=>"data: "+JSON.stringify({
    id:"fixture",object:"chat.completion.chunk",created:1,model:"local",
    choices:[{index:0,delta,finish_reason}],
  })+"\n\n";
  return new Response(chunk({role:"assistant"})+chunk(delta)+chunk({},finish)+"data: [DONE]\n\n",
    {headers:{"Content-Type":"text/event-stream"}});
}
function tool(n,action,text) {
  return stream({tool_calls:[{index:0,id:"fixture_"+n,type:"function",function:{
    name:"osa_work",arguments:JSON.stringify({action,text}),
  }}]},"tool_calls");
}
const model=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req) {
  if(!req.url.endsWith("/chat/completions")) return new Response(null,{status:404});
  const {messages,tools=[]}=await req.json();
  const last=messages.at(-1),body=JSON.stringify(last.content);
  // Composer predictions are independent of the Worker turn.
  if(body.includes("<composer-prediction>") || !tools.some(t=>t.function?.name==="osa_work"))
    return stream({content:""});
  const name=cases.find(key=>messages.some(m=>m.role==="user" && JSON.stringify(m.content).includes(key)));
  if(!name) return stream({content:"Unrecognized fixture"});
  const trace=calls.get(name);
  trace.push(body);
  if(name==="THREE_ARRAYS" && trace.length<=3) return tool(trace.length,"report",invalid);
  switch(trace.length) {
    case 1:return tool(1,"report",detailed);
    case 2:return tool(2,"show","");
    case 3:return tool(3,"report",malformed);
    case 4:return tool(4,"report",name===cases[0]?invalid:JSON.stringify(corrected));
    default:
      // If the guard fails, make that observable and stop rather than looping.
      return stream({content:"End of fixture"});
  }
}});

function environment() {
  const system=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(path|pathext|systemroot|systemdrive|windir|comspec)$/i.test(key)));
  return {...system,HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root,
    PI_CODING_AGENT_DIR:profile,OMP_DAEMON_DIR:join(root,"daemon"),OMP_DAEMON_IDLE_EXIT_GRACE_MS:"250",
    OSA_HOME:home,OSA_OMP_CLI:wrapper,PI_NOTIFICATIONS:"off",PI_AUTO_QA:"0"};
}
async function until(check,label) {
  const end=Date.now()+55000;
  while(Date.now()<end) {
    if(check()) return;
    await Bun.sleep(100);
  }
  const state=store.run("list").map(t=>({id:t.id,phase:t.phase,presence:t.presence,reason:t.reason}));
  throw Error(label+" timed out "+JSON.stringify({state,calls:cases.map(k=>calls.get(k).length)}));
}

let dispatcher;
try {
  mkdirSync(profile);
  json(join(profile,"config.yml"),{startup:{setupWizard:false,checkUpdate:false},update:{auto:false},
    modelRoles:{default:"fixture/local"},mcp:{shared:false,enableProjectConfig:false},
    task:{crossInstance:false},retry:{enabled:false}});
  json(join(profile,"models.yml"),{providers:{fixture:{api:"openai-completions",
    baseUrl:model.url.origin+"/v1",apiKey:"fixture",
    models:[{id:"local",name:"Fixture",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}]}}});
  writeFileSync(wrapper,`
    const original=globalThis.fetch;
    globalThis.fetch=(input,init)=>{
      if(new URL(input.url??input).origin!==${JSON.stringify(model.url.origin)}) throw Error("Loopback only");
      return original(input,{...init,redirect:"error"});
    };
    process.argv[1]=${JSON.stringify(cli)};
    const {runCli}=await import(${JSON.stringify(pathToFileURL(cli).href)});
    await runCli(process.argv.slice(2));
  `);
  const ids=cases.map(project=>{
    const dir=join(root,project);
    mkdirSync(dir);
    store.run("project",{name:project,root:dir});
    return store.run("delegate",{requestId:project,project,request:project,goals:[project]},
      {kind:"local",actor:"router",source:"model"}).ids[0];
  });
  dispatcher=Bun.spawn([process.execPath,join(repo,"bin/osa.mjs"),"dispatch"],{
    cwd:root,env:environment(),windowsHide:true,stdout:"ignore",stderr:"inherit",
  });
  await until(()=>dispatcher.exitCode!==null,"PTY Workers settle, exit and release the dispatcher");
  assert.equal(await dispatcher.exited,0);
  const [blocked,success,repeated]=ids.map(id=>store.run("show",{id}));
  for(const t of [blocked,success,repeated]) {
    assert.equal(t.presence,"offline");
    assert.equal(t.assignments.length,1);
    assert.equal(t.assignments[0].mode,"pty");
    assert.equal(t.assignments[0].background,true);
    assert.equal(t.assignments[0].status,"exited");
  }
  const failed=calls.get(cases[0]),fixed=calls.get(cases[1]);
  assert.equal(failed.length,4,"the third failed report must abort before the model can respond again");
  assert.match(failed[1],/report\.checks/);
  assert.match(failed[1],/字符串/);
  assert.match(failed[1],/数组/);
  assert.match(failed[3],/JSON/i);
  assert.equal(blocked.phase,"check");
  assert.ok(!blocked.delivery);
  assert.deepEqual(blocked.pending.map(job=>job.state),["check"]);
  assert.equal(store.run("history",{id:blocked.id}).filter(e=>e.action==="report").length,0);
  const drafts=ticketData(store,blocked.id).reportFailures;
  assert.deepEqual(drafts.map(f=>f.raw),[invalid,malformed,detailed]);
  assert.deepEqual(drafts.map(f=>f.stopped),[true,false,false]);
  assert.equal(calls.get("THREE_ARRAYS").length,3,"no fourth model request after three rejected reports");
  assert.equal(repeated.phase,"check");
  assert.ok(!repeated.delivery);
  assert.equal(fixed.length,5,"a corrected report should be able to finish its turn");
  assert.equal(success.phase,"review");
  assert.equal(success.delivery.summary,corrected.summary);
  assert.equal(success.delivery.checks,corrected.checks);
  assert.equal(success.delivery.version,"V1");
  assert.deepEqual(success.pending,[]);
  console.log("PASS real PTY: repeated and mixed invalid reports stop at three, exact drafts survive, a corrected third report reaches V1");
} finally {
  if(dispatcher?.exitCode===null) {
    for(const ticket of store.run("list")) if(ticket.presence!=="offline") store.run("stop",{id:ticket.id});
    await until(()=>dispatcher.exitCode!==null,"isolated dispatcher cleanup");
  }
  model.stop(true);
  store.close();
  await Bun.sleep(1800);
  assert.equal(dirname(root),base);
  assert.ok(basename(root).startsWith("osa-report-retry-"));
  rmSync(root,{recursive:true,force:true,maxRetries:50,retryDelay:100});
}
