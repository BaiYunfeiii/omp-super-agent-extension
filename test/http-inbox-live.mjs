// Real osa web, detached dispatcher, RPC OMP, SQLite and a loopback model.
import assert from "node:assert/strict";
import {createHash,randomBytes} from "node:crypto";
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {openStore} from "../src/store.mjs";

const repo=resolve(import.meta.dir,".."),base=resolve(tmpdir()),root=mkdtempSync(join(base,"osa-http-live-"));
const cli=join(repo,".runtime/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js");
const home=join(root,"state"),profile=join(root,"profile"),project=join(root,"project"),wrapper=join(root,"omp.mjs");
const token=randomBytes(32).toString("base64url"),store=openStore(home);
const json=(file,obj)=>writeFileSync(file,JSON.stringify(obj));
let gateway,origin,requests=0,allowAsk=false;
const model=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
  const {messages}=await req.json(),last=messages.at(-1),content=JSON.stringify(last.content);
  assert.ok(!JSON.stringify(messages).includes(token));
  let delta={content:"Recorded"},finish="stop";
  if(last.role==="user" && content.includes("OSA_WORK ") && content.includes("HTTP_FIXTURE")) {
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
  throw Error(label+" timed out · "+JSON.stringify(store.run("list").map(t=>[t.phase,t.reason,t.presence])));
}
async function start() {
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(path|pathext|systemroot|systemdrive|windir|comspec)$/i.test(key)));
  Object.assign(env,{HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root,
    PI_CODING_AGENT_DIR:profile,OMP_DAEMON_DIR:join(root,"daemon"),OMP_DAEMON_IDLE_EXIT_GRACE_MS:"250",
    OSA_HOME:home,OSA_OMP_CLI:wrapper,PI_NOTIFICATIONS:"off"});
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
  origin=new URL(line.trim()).origin;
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
  const {id,receiptId}=await post(),ticket=()=>store.run("show",{id});
  await until(()=>requests===1 && ticket().presence==="online","first OMP claim");
  const {owner,session}=ticket();
  gateway.kill("SIGKILL");await gateway.exited;
  process.kill(owner.pid,0);
  allowAsk=true;
  await until(()=>ticket().question && ticket().presence==="offline","question while Gateway is down");
  await start();
  assert.equal((await post()).receiptId,receiptId);
  const answer={kind:"answer",question:ticket().question.id,text:"ANSWER_FIXTURE",eventId:"answer"};
  assert.equal((await post(answer)).status,"answered");
  assert.equal((await post(answer)).duplicate,true);
  await until(()=>ticket().delivery?.summary==="HTTP_COMPLETE" && ticket().presence==="offline","delivery");
  assert.equal(ticket().session.id,session.id);
  assert.equal(ticket().assignments.length,2);
  assert.equal(ticket().pending.length,0);
  assert.equal(requests,2);
  console.log("PASS HTTP explicit request, RPC progress after Gateway SIGKILL, deduplicated answer and same-session delivery");
} finally {
  allowAsk=true;
  if(gateway?.exitCode===null && !gateway.signalCode) gateway.kill();
  await gateway?.exited;
  model.stop(true);store.close();
  await Bun.sleep(4500); // detached dispatchers close after their idle timeout
  assert.equal(dirname(root),base);assert.ok(basename(root).startsWith("osa-http-live-"));
  rmSync(root,{recursive:true,force:true,maxRetries:50,retryDelay:100});
}
