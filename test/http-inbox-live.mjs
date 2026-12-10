// Real osa web, detached dispatcher, hosted OMP, SQLite and a loopback model.
import assert from "node:assert/strict";
import {createHash,randomBytes} from "node:crypto";
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {openStore} from "../src/store.mjs";
import {mainRouterId} from "../src/main-router.mjs";
import {createRouter,routerSession} from "../src/routers.mjs";
import {setRouterSource} from "../src/listener.mjs";
import {closeRouters} from "./close-routers.mjs";

const repo=resolve(import.meta.dir,".."),base=resolve(tmpdir()),root=mkdtempSync(join(base,"osa-http-live-"));
const cli=join(repo,".runtime/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js");
const home=join(root,"state"),profile=join(root,"profile"),project=join(root,"project"),wrapper=join(root,"omp.mjs");
const token=randomBytes(32).toString("base64url"),store=openStore(home);
const json=(file,obj)=>writeFileSync(file,JSON.stringify(obj));
let gateway,origin,cookie,requests=0,allowAsk=false,routes=0;
const model=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
  const {messages,tools}=await req.json(),last=messages.at(-1),content=JSON.stringify(last.content);
  assert.ok(!JSON.stringify(messages).includes(token));
  let delta={content:"Recorded"},finish="stop";
  if(content.includes("<composer-prediction>")) delta={content:""};
  else if(tools?.some(tool=>tool.function?.name==="osa_route") && last.role==="user") {
    routes++;
    assert.equal(messages.filter(m=>m.role==="user").length,1);
    const args=content.includes("CONSULT_FIXTURE")
      ? {action:"reply",text:"LOCAL_ONLY_REPLY"}
      : {action:"delegate",text:JSON.stringify({goals:["Investigate HTTP_FIXTURE"]})};
    delta={tool_calls:[{index:0,id:"route_"+routes,type:"function",
      function:{name:"osa_route",arguments:JSON.stringify(args)}}]};
    finish="tool_calls";
  } else if(last.role==="user" && content.includes("OSA_WORK ") && content.includes("HTTP_FIXTURE")) {
    requests++;
    const answered=content.includes("ANSWER_FIXTURE");
    if(!answered) while(!allowAsk) await Bun.sleep(50);
    const args=answered ? {action:"report",text:JSON.stringify({
      summary:"HTTP_COMPLETE",checks:"loopback",files:[],addressed:[],
    })} : {action:"ask",text:"Which scope?"};
    delta={tool_calls:[{index:0,id:"call_"+requests,type:"function",
      function:{name:"osa_work",arguments:JSON.stringify(args)}}]};
    finish="tool_calls";
  }
  const part=(delta,finish_reason=null)=>"data: "+JSON.stringify({
    id:"fixture",object:"chat.completion.chunk",created:1,model:"local",choices:[{index:0,delta,finish_reason}],
  })+"\n\n";
  return new Response(part({role:"assistant"})+part(delta)+part({},finish)+"data: [DONE]\n\n",
    {headers:{"Content-Type":"text/event-stream"}});
}});
async function until(check,label) {
  const end=Date.now()+45_000;
  while(Date.now()<end) {
    const value=check();
    if(value) return value;
    await Bun.sleep(100);
  }
  throw Error(label+" timed out · "+JSON.stringify(store.run("list").map(t=>[t.phase,t.reason,t.presence]))+
    JSON.stringify(store.run("listener.events",{source:"im"}).map(r=>[r.status,r.kind])));
}
function environment() {
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(path|pathext|systemroot|systemdrive|windir|comspec)$/i.test(key)));
  Object.assign(env,{HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root,
    PI_CODING_AGENT_DIR:profile,OMP_DAEMON_DIR:join(root,"daemon"),OMP_DAEMON_IDLE_EXIT_GRACE_MS:"250",
    OSA_HOME:home,OSA_OMP_CLI:wrapper,PI_NOTIFICATIONS:"off"});
  return env;
}
async function viaExample(patch={}) {
  const child=Bun.spawn([process.execPath,join(repo,"examples/listener.mjs"),"ingest"],{
    cwd:root,env:environment(),stdin:"pipe",stdout:"pipe",stderr:"inherit",windowsHide:true});
  child.stdin.write(JSON.stringify({version:1,source:"im",space:"group",thread:"cli",eventId:"cli",
    actor:{kind:"person",id:"operator"},kind:"request",text:"HTTP_FIXTURE",...patch}));
  await child.stdin.end();
  const body=await new Response(child.stdout).text();
  assert.equal(await child.exited,0);
  return JSON.parse(body);
}
async function start() {
  const env=environment();
  gateway=Bun.spawn([process.execPath,join(repo,"bin/osa.mjs"),"web","--no-open"],
    {cwd:root,env,stdout:"pipe",stderr:"inherit",windowsHide:true});
  const reader=gateway.stdout.getReader();
  let line="";
  while(!line.includes("\n")) {
    const {done,value}=await reader.read();
    assert.ok(!done,"Gateway exited before login");
    line+=Buffer.from(value).toString();
  }
  reader.releaseLock();
  const login=new URL(line.trim());
  origin=login.origin;
  const response=await fetch(origin+"/api/login",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},
    body:JSON.stringify({token:new URLSearchParams(login.hash.slice(1)).get("token")})});
  assert.equal(response.status,200);
  cookie=response.headers.get("set-cookie").split(";")[0];
}
async function manage(id,input,expectFailure=false) {
  const response=await fetch(origin+"/api/sessions/"+id+(input?"/actions":""),{
    method:input?"POST":"GET",headers:{Origin:origin,Cookie:cookie,"Content-Type":"application/json"},
    body:input?JSON.stringify(input):undefined});
  const result=await response.json();
  assert.equal(response.ok,!expectFailure,JSON.stringify(result.error));
  return result;
}
async function post(patch={}) {
  const response=await fetch(origin+"/inbox",{method:"POST",
    headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
    body:JSON.stringify({version:1,source:"im",space:"group",thread:"case",eventId:"request",
      actor:{kind:"person",id:"operator"},kind:"request",text:"HTTP_FIXTURE",...patch})});
  const receipt=await response.json();
  assert.equal(response.status,200,JSON.stringify(receipt));
  return receipt;
}
try {
  mkdirSync(profile);mkdirSync(project);
  json(join(profile,"config.yml"),{startup:{setupWizard:false,checkUpdate:false},update:{auto:false},
    modelRoles:{default:"fixture/local"},mcp:{shared:false,enableProjectConfig:false},
    task:{crossInstance:false},retry:{enabled:false}});
  json(join(profile,"models.yml"),{providers:{fixture:{api:"openai-completions",
    baseUrl:model.url.origin+"/v1",apiKey:"fixture",
    models:[{id:"local",name:"Fixture",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}]}}});
  writeFileSync(wrapper,`
    const original=globalThis.fetch;
    globalThis.fetch=(input,init)=>{
      if(new URL(input.url??input).origin!==${JSON.stringify(model.url.origin)}) throw Error("Local fixture only");
      return original(input,{...init,redirect:"error"});
    };
    process.argv[1]=${JSON.stringify(cli)};
    const {runCli}=await import(${JSON.stringify(pathToFileURL(cli).href)});
    await runCli(process.argv.slice(2));
  `);
  store.run("project",{name:"shop",root:project});
  const p={scope:"project",project:"shop",patch:{wake:"explicit",workspace:"current"}};
  const preview=store.run("policy.preview",p);
  store.run("policy.apply",{...p,expectedVersion:preview.version,expectedImpact:preview.impact});
  store.run("listener.register",{source:"im",project:"shop",spaces:["group"],actors:["operator"]});
  json(join(home,"http-inbox.json"),[{source:"im",sha256:createHash("sha256").update(token).digest("hex")}]);
  await start();
  const queued=await post(),main=mainRouterId(store);
  assert.equal(queued.status,"queued");
  assert.equal(queued.routerId,main);
  assert.equal((await post()).receiptId,queued.receiptId);
  await until(()=>store.run("listener.events",{source:"im"})[0]?.status==="created","Router dispatch");
  const {id,receiptId}=await post(),ticket=()=>store.run("show",{id});
  assert.equal(receiptId,queued.receiptId);
  assert.equal((await manage(id)).routerId,main);
  const router=await manage(main);
  assert.ok(router.tickets.includes(id));
  await until(()=>requests===1 && ticket().presence==="online","first OMP claim");
  const {owner,session}=ticket();
  const live=await manage(id);
  assert.equal(live.mode,"pty");
  assert.equal(live.hosted,true);
  assert.equal(live.background,true);
  assert.equal(live.pid,owner.pid);
  const socket=new WebSocket(origin.replace(/^http:/,"ws:")+"/api/tickets/"+id+"/terminal",{
    headers:{Origin:origin,Cookie:cookie},
  });
  let snapshot;
  socket.onmessage=event=>{snapshot??=JSON.parse(event.data);};
  await until(()=>snapshot || socket.readyState===WebSocket.CLOSED,"attach while HTTP work is running");
  assert.equal(snapshot?.type,"snapshot",snapshot?.message);
  assert.equal(snapshot.writer,true);
  assert.equal(snapshot.pid,owner.launcher);
  assert.equal(ticket().owner.pid,owner.pid);
  gateway.kill("SIGKILL");await gateway.exited;
  await until(()=>socket.readyState===WebSocket.CLOSED,"Gateway death disconnects the terminal");
  process.kill(owner.pid,0);
  allowAsk=true;
  await until(()=>ticket().question && ticket().presence==="offline","question while Gateway is down");
  await start();
  assert.equal((await post()).receiptId,receiptId);
  const consult={kind:"consult",eventId:"consult",text:"CONSULT_FIXTURE"};
  assert.equal((await post(consult)).routerId,main);
  await until(()=>store.run("listener.events",{source:"im"}).some(r=>r.status==="consulted"),"Router consult");
  assert.ok(!JSON.stringify(await post(consult)).includes("LOCAL_ONLY_REPLY"));
  assert.equal(store.run("list").length,1);
  assert.equal((await manage(main)).sid,router.sid);
  const transcript=readFileSync(routerSession(store,main).file,"utf8");
  assert.doesNotMatch(transcript,/CONSULT_FIXTURE|LOCAL_ONLY_REPLY|HTTP_FIXTURE/);
  console.log("PASS main Router receives HTTP dispatch and isolated consultation, with local-only reply");
  const answer={kind:"answer",question:ticket().question.id,text:"ANSWER_FIXTURE",eventId:"answer"};
  assert.equal((await post(answer)).status,"answered");
  assert.equal((await post(answer)).duplicate,true);
  await until(()=>ticket().delivery?.summary==="HTTP_COMPLETE" && ticket().presence==="offline","delivery");
  assert.equal(ticket().session.id,session.id);
  assert.equal(ticket().assignments.length,2);
  assert.equal(ticket().pending.length,0);
  assert.equal(requests,2);
  assert.equal(routes,2);
  console.log("PASS HTTP explicit request, PTY progress after Gateway SIGKILL, deduplicated answer and same-session delivery");
  const previous=await manage(id);
  assert.equal(previous.runs.length,2);
  assert.ok(previous.runs.every(run=>run.mode==="pty"));
  await manage(id,{action:"start",rev:previous.rev,runId:null});
  await until(()=>store.db.query("SELECT token FROM worker_runtime WHERE token=?").get(store.owner(id)?.token??""),"Worker control ready");
  const current=await manage(id);
  assert.equal(current.mode,"pty");
  assert.equal(current.sid,session.id);
  assert.ok(current.controllable);
  const old={runId:current.runId,rev:current.rev};
  await manage(id,{action:"restart",...old});
  await until(()=>ticket().presence==="online" && ticket().owner.pid!==current.pid,"fresh Worker after restart");
  await until(()=>store.db.query("SELECT token FROM worker_runtime WHERE token=?").get(store.owner(id)?.token??""),"restarted control ready");
  const resumed=await manage(id);
  assert.equal(resumed.sid,current.sid);
  assert.notEqual(resumed.runId,current.runId);
  await manage(id,{action:"exit",...old},true);
  await manage(id,{action:"exit",runId:resumed.runId,rev:resumed.rev});
  await until(()=>!store.owner(id),"graceful Worker exit");
  assert.equal(ticket().delivery.summary,"HTTP_COMPLETE");
  console.log("PASS Worker start, restart with same session, stale control rejection and graceful exit");
  const fresh=store.run("create",{project:"shop",goal:"First interactive launch"});
  await manage(fresh.id,{action:"start",rev:fresh.rev,runId:null});
  await until(()=>store.db.query("SELECT token FROM worker_runtime WHERE token=?").get(store.owner(fresh.id)?.token??""),"first interactive control ready");
  const first=await manage(fresh.id);
  assert.ok(first.sid);
  await manage(fresh.id,{action:"exit",runId:first.runId,rev:first.rev});
  await until(()=>!store.owner(fresh.id),"first interactive exit");
  const empty=await manage(fresh.id);
  assert.ok(empty.hasSession && store.get(fresh.id).assignments.at(-1).emptyDigest,"missing empty session proof");
  await manage(fresh.id,{action:"start",rev:empty.rev,runId:null});
  await until(()=>store.db.query("SELECT token FROM worker_runtime WHERE token=?").get(store.owner(fresh.id)?.token??""),"empty session restored");
  const restored=await manage(fresh.id);
  assert.equal(restored.sid,first.sid);
  await manage(fresh.id,{action:"exit",runId:restored.runId,rev:restored.rev});
  await until(()=>!store.owner(fresh.id),"empty session exits again");
  const history=store.get(fresh.id).session;
  const {checkHistory}=await import("../src/recovery.mjs");
  checkHistory(store.get(fresh.id));
  writeFileSync(history.file,JSON.stringify({type:"session",id:history.id,cwd:project,changed:true})+"\n");
  assert.throws(()=>checkHistory(store.get(fresh.id)),/损坏/);
  console.log("PASS first launch and same-ID recovery before any conversation");
  gateway.kill("SIGKILL");await gateway.exited;
  const special=createRouter(store,{project:"shop",name:"CLI coordination"});
  setRouterSource(store,{source:"im",routerId:special.id});
  const initial=await viaExample();
  assert.equal(initial.status,"queued");
  assert.equal(initial.routerId,special.id);
  await until(()=>store.run("listener.events",{source:"im"}).find(r=>r.receiptId===initial.receiptId)?.id,"CLI route");
  const replay=await viaExample();
  assert.ok(replay.duplicate && replay.receiptId===initial.receiptId);
  const cliTicket=()=>store.run("show",{id:replay.id});
  await until(()=>cliTicket().question && cliTicket().presence==="offline","CLI Worker asks");
  const cliAnswer={kind:"answer",question:cliTicket().question.id,text:"ANSWER_FIXTURE",eventId:"cli-answer"};
  assert.equal((await viaExample(cliAnswer)).status,"answered");
  assert.ok((await viaExample(cliAnswer)).duplicate);
  await until(()=>cliTicket().delivery && cliTicket().presence==="offline","CLI answer wakes original Worker");
  assert.ok(cliTicket().assignments.every(a=>a.mode==="pty" && a.background));
  assert.equal(routes,3);
  assert.equal(requests,4);
  console.log("PASS example CLI without Gateway, dedicated source Router, same receipt and direct answer wake");
} finally {
  allowAsk=true;
  if(gateway?.exitCode===null && !gateway.signalCode) gateway.kill();
  await gateway?.exited;
  await closeRouters(store);
  model.stop(true);store.close();
  await Bun.sleep(4500); // detached dispatchers close after their idle timeout
  assert.equal(dirname(root),base);assert.ok(basename(root).startsWith("osa-http-live-"));
  rmSync(root,{recursive:true,force:true,maxRetries:50,retryDelay:100});
}
