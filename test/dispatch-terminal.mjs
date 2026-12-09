// Real OMP and a loopback model. No personal profile, model, or notifications.
import assert from "node:assert/strict";
import {spawn,spawnSync} from "node:child_process";
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {createInterface} from "node:readline";
import {pathToFileURL} from "node:url";
import {stripVTControlCharacters} from "node:util";
import {openStore} from "../src/store.mjs";

const repo=resolve(import.meta.dir,"..");
const poc=process.argv.includes("--poc");
const modules=resolve(process.argv.slice(2).find(arg=>!arg.startsWith("--")) ?? join(repo,".runtime","node_modules"));
const cli=join(modules,"@oh-my-pi","pi-coding-agent","dist","cli.js");
const base=resolve(tmpdir());
const root=mkdtempSync(join(base,"osa-dispatch-"));
const home=join(root,"state"), project=join(root,"project"), profile=join(root,"profile");
const reference=join(root,"reference"), referenceFile=join(reference,"fixture.txt");
const wrapper=join(root,"omp.mjs");
const store=openStore(home);
let routerClosed=false, workerRequests=0, routerRequest, followUp, attachment;

function modelReply(delta, finishReason="stop") {
  const part=(delta, reason=null)=>"data: "+JSON.stringify({
    id:"fixture",object:"chat.completion.chunk",created:1,model:"local",
    choices:[{index:0,delta,finish_reason:reason}],
  })+"\n\n";
  return new Response(part({role:"assistant"})+part(delta)+part({},finishReason)+"data: [DONE]\n\n",
    {headers:{"Content-Type":"text/event-stream"}});
}
const tool=(name,args,id)=>modelReply({tool_calls:[{index:0,id:"call_"+id,type:"function",
  function:{name,arguments:JSON.stringify(args)}}]},"tool_calls");
const osa=(name,action,value)=>tool(name,{action,text:typeof value==="string"?value:JSON.stringify(value)},action);
const report=scope=>osa("osa_work","report",{summary:"FOUND "+scope,
  checks:"local fixture",files:[],addressed:[]});
const model=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req) {
  if(!req.url.endsWith("/chat/completions")) return new Response(null,{status:404});
  const {messages,tools=[]}=await req.json();
  const last=messages.at(-1), names=tools.map(item=>item.function?.name);
  const message=JSON.stringify(last.content);
  if(poc && last.role==="tool") {
    if(message.includes("B018_REFERENCE_OK")) return osa("osa_work","attachment",attachment);
    if(message.includes("B018_ATTACHMENT_OK")) return osa("osa_work","write",{
      path:"poc/probe.mjs",content:'console.log("B018_CHECK_OK");\n',
    });
    if(message.includes("poc/probe.mjs") && message.includes("digest")) return osa("osa_work","check","poc");
    if(message.includes("B018_CHECK_OK")) return report("compatibility");
  }
  if(last.role!=="user") return modelReply({content:"已记录"});
  if(names.includes("osa_work") && message.includes("FOLLOW_UP_FIXTURE")) {
    followUp=JSON.stringify(messages);
    return modelReply({content:"FOLLOW_UP_CONVERSATION_OK"});
  }
  if(names.includes("osa_route")) {
    routerRequest=names;
    assert.match(message,/DELEGATE_FIXTURE/);
    return osa("osa_route","delegate",{goals:["Compatibility research","Migration research"]});
  }
  if(!message.includes("OSA_WORK ")) return modelReply({content:"Fixture session"});
  assert.ok(names.includes("osa_work"));
  assert.ok(message.includes("DELEGATE_FIXTURE"),"work input retains the original request");
  workerRequests++;
  while(!routerClosed) await Bun.sleep(100);
  if(message.includes("Compatibility research")) {
    if(poc) return osa("osa_work","reference",referenceFile);
    return report("compatibility");
  }
  return report("migration");
}});

async function until(fn,label,ms=35_000) {
  const deadline=Date.now()+ms;
  while(Date.now()<deadline) {
    const result=fn();
    if(result) return result;
    await Bun.sleep(100);
  }
  const log=join(home,"dispatch.log");
  throw Error(label+(existsSync(log)?" · "+readFileSync(log,"utf8").slice(-1400):""));
}

let router,routerExit,tty,ttyExit;
try {
  mkdirSync(project);
  mkdirSync(profile);
  if(poc) {
    const git=(...args)=>{
      const result=spawnSync("git",args,{cwd:project,encoding:"utf8",windowsHide:true});
      assert.equal(result.status,0,result.stderr);
    };
    git("init");
    writeFileSync(join(project,"README.md"),"PoC fixture\n");
    git("add","README.md");
    git("-c","user.name=OSA fixture","-c","user.email=fixture@localhost","-c","commit.gpgsign=false","commit","-m","Baseline");
    mkdirSync(reference);
    writeFileSync(referenceFile,"B018_REFERENCE_OK\n");
  }
  store.run("project",{name:"fixture",root:project});
  if(poc) store.run("project.settings",{project:"fixture",permissions:{
    write:"worktree",readRoots:[reference],commands:{poc:{executable:process.execPath,args:["run","poc/probe.mjs"]}},
  }});
  writeFileSync(join(profile,"config.yml"),JSON.stringify({
    startup:{setupWizard:false,checkUpdate:false},update:{auto:false},
    modelRoles:{default:"fixture/local"},mcp:{shared:false,enableProjectConfig:false},
    task:{crossInstance:false},retry:{enabled:false},
  }));
  writeFileSync(join(profile,"models.yml"),JSON.stringify({providers:{fixture:{
    api:"openai-completions",baseUrl:model.url.origin+"/v1",apiKey:"local-fixture",
    models:[{id:"local",name:"Fixture",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
  }}}));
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
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(path|pathext|systemroot|systemdrive|windir|comspec)$/i.test(key)));
  Object.assign(env,{
    HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root,
    PI_CODING_AGENT_DIR:profile,OMP_DAEMON_DIR:join(root,"daemon"),OMP_DAEMON_IDLE_EXIT_GRACE_MS:"250",
    OSA_HOME:home,OSA_OMP_CLI:wrapper,OSA_ROLE:"router",OSA_DISPATCH_RUNTIME:process.execPath,
    PI_AUTO_QA:"0",PI_NOTIFICATIONS:"off",
  });
  router=spawn(process.execPath,[wrapper,"--mode","rpc","--extension",repo,"--tools","osa_route",
    "--no-title","--model","fixture/local"],{env,cwd:root,windowsHide:true,stdio:["pipe","pipe","ignore"]});
  routerExit=new Promise(resolve=>router.once("close",resolve));
  let ready=false,settled=false;
  createInterface({input:router.stdout}).on("line",line=>{
    try {
      const event=JSON.parse(line);
      if(event.type==="ready") ready=true;
      if(event.type==="session_settled") settled=true;
    } catch {}
  });
  await until(()=>ready,"Router RPC ready");
  router.stdin.write(JSON.stringify({type:"prompt",message:"/osa run fixture DELEGATE_FIXTURE compare compatibility and migration"})+"\n");
  await until(()=>settled && store.run("dispatch.jobs").length===2,"Router submits two tickets");
  assert.deepEqual(routerRequest,["osa_route"]);
  if(poc) {
    const first=store.run("dispatch.jobs")[0];
    const attached=store.run("attachment.add",{id:first.id,name:"Fixture",text:"B018_ATTACHMENT_OK"});
    attachment=attached.attachments[0].id;
    assert.ok(!JSON.stringify(attached).includes("B018_ATTACHMENT_OK"));
  }
  await until(()=>workerRequests>0,"a Worker starts before Router exits");
  router.stdin.end();
  assert.equal(await routerExit,0);
  routerClosed=true;
  const delivered=await until(()=>{
    const jobs=store.run("dispatch.jobs");
    return jobs.every(t=>t.delivery && t.presence==="offline" && t.historyFilePresent) && jobs;
  },"both read-only tickets deliver after Router exits");
  assert.equal(workerRequests,2);
  assert.equal(new Set(delivered.map(t=>t.session.id)).size,2);
  assert.deepEqual(delivered.map(t=>t.delivery.summary),["FOUND compatibility","FOUND migration"]);
  if(poc) {
    const first=delivered[0];
    assert.equal(first.workspace.mode,"worktree");
    assert.match(readFileSync(join(first.dir,"poc","probe.mjs"),"utf8"),/B018_CHECK_OK/);
    assert.ok(!existsSync(join(project,"poc")));
    assert.ok(store.run("history",{id:first.id}).some(row=>row.action==="command" && row.detail.name==="poc"));
    console.log("PASS original ticket read the approved directory and its attachment, created a PoC and ran the fixed command");
  }
  console.log("PASS Router only coordinates; two Workers deliver after Router exits and their conversations are saved");

  const {PtySession}=await import(pathToFileURL(join(modules,"@oh-my-pi","pi-natives","native","index.js")).href);
  const ticket=delivered[0];
  let tail="", exited=false;
  tty=new PtySession();
  ttyExit=tty.startArgv({
    application:process.execPath,cwd:root,env,cols:140,rows:42,timeoutMs:50_000,
    args:[join(repo,"bin","osa.mjs"),"worker",ticket.id],
  },(error,chunk)=>{tail=(tail+(error || chunk)).slice(-16000);}).then(result=>{exited=true;return result;});
  try {
    await until(()=>{
      if(exited) throw Error("The original native worker failed to reopen · "+stripVTControlCharacters(tail).slice(-1200));
      return store.run("show",{id:ticket.id}).presence==="online" &&
        stripVTControlCharacters(tail).includes("Worker "+ticket.id);
    },"native Worker is attached");
    assert.equal(store.run("show",{id:ticket.id}).session.id,ticket.session.id);
    await Bun.sleep(600);
    tty.write("FOLLOW_UP_FIXTURE\r");
    await until(()=>followUp && stripVTControlCharacters(tail).includes("FOLLOW_UP_CONVERSATION_OK"),"native follow-up reply");
    assert.match(followUp,/FOUND compatibility/);
    tty.write("/quit\r");
    assert.equal((await ttyExit).exitCode,0);
    console.log("PASS native Worker reopened the same session ID and answered a follow-up with original context");
  } finally {
    if(!exited && tty.pid()) tty.kill();
    await ttyExit;
  }
} finally {
  routerClosed=true;
  if(router && router.exitCode===null) router.kill();
  await routerExit;
  model.stop(true);
  store.close();
  await Bun.sleep(4500);
  assert.equal(dirname(root),base);
  assert.ok(basename(root).startsWith("osa-dispatch-"));
  rmSync(root,{recursive:true,force:true,maxRetries:50,retryDelay:100});
}
