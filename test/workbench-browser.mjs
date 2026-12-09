// Windows acceptance with installed Chromium and OMP, a temporary DB, and a loopback model.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {stripVTControlCharacters} from "node:util";
import {chromium} from "playwright-core";
import {openStore} from "../src/store.mjs";
import {startWorkbench} from "../src/web-server.mjs";

const repo=resolve(import.meta.dir,"..");
const modules=join(repo,".runtime","node_modules");
const omp=join(modules,"@oh-my-pi","pi-coding-agent","dist","cli.js");
const entry=join(repo,"bin","osa.mjs");
const shots=process.env.OSA_WEB_SCREENSHOTS;
const browserEnv={...process.env};
const chrome=[
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(file=>file && existsSync(file));
assert.ok(chrome,"请设置 CHROME_PATH 指向 Chromium 浏览器");
const temp=resolve(tmpdir());
// Windows keeps the OMP native library mapped until the test process exits.
// A parent process owns the fixture so its cleanup runs after releasing it.
if(!process.env.OSA_BROWSER_TEST_CHILD) {
  const fixture=mkdtempSync(join(temp,"osa-web-accept-"));
  let code=1;
  try {
    code=await Bun.spawn([process.execPath,import.meta.path],{
      env:{...process.env,OSA_BROWSER_TEST_CHILD:fixture},stdout:"inherit",stderr:"inherit",
    }).exited;
  } finally {
    removeFixture(fixture);
  }
  process.exit(code);
}
const root=resolve(process.env.OSA_BROWSER_TEST_CHILD);
assert.equal(dirname(root),temp);
assert.ok(basename(root).startsWith("osa-web-accept-"));
const state=join(root,"state"), project=join(root,"project"), profile=join(root,"profile");
const reference=join(root,"reference"), file=join(reference,"fixture.txt");
const wrapper=join(root,"omp.mjs");
const store=openStore(state);
let browser, app, tty, ttyExit, ttyEnded=false, terminal="", allowResult=false, followUp;
let requested=0, submission;
const compatibility="导出模块兼容性 PoC", discussion="同步脚本调研";
const question="请选择同步策略";

function modelReply(delta,reason="stop") {
  const chunk=(delta,finish_reason=null)=>"data: "+JSON.stringify({
    id:"fixture",object:"chat.completion.chunk",created:1,model:"local",
    choices:[{index:0,delta,finish_reason}],
  })+"\n\n";
  return new Response(chunk({role:"assistant"})+chunk(delta)+chunk({},reason)+"data: [DONE]\n\n",
    {headers:{"Content-Type":"text/event-stream"}});
}
function tool(name,action,value) {
  return modelReply({tool_calls:[{index:0,id:"call_"+action,type:"function",function:{
    name,arguments:JSON.stringify({action,text:typeof value==="string"?value:JSON.stringify(value)}),
  }}]},"tool_calls");
}
const report=(scope)=>tool("osa_work","report",{
  summary:scope,checks:"合成项目验证通过",files:[],addressed:[],
});
const model=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req) {
  if(!req.url.endsWith("/chat/completions")) return new Response(null,{status:404});
  const {messages,tools=[]}=await req.json();
  const last=messages.at(-1);
  const content=JSON.stringify(last.content), names=tools.map(item=>item.function?.name);
  if(last.role==="tool" && names.includes("osa_work")) {
    if(content.includes("WEB_REFERENCE_OK")) return tool("osa_work","write",{
      path:"poc/check.mjs",content:'console.log("WEB_POC_OK");\n',
    });
    if(content.includes("poc/check.mjs") && content.includes("digest")) return tool("osa_work","check","export-check");
    if(content.includes("WEB_POC_OK")) return report("PoC 验证通过");
  }
  if(last.role!=="user") return modelReply({content:"已记录"});
  if(names.includes("osa_route") && content.includes("WEB_ACCEPTANCE")) {
    requested++;
    assert.deepEqual(names,["osa_route"]);
    return tool("osa_route","delegate",{goals:[compatibility,discussion]});
  }
  if(names.includes("osa_work") && content.includes("FOLLOW_UP_WEB")) {
    followUp=JSON.stringify(messages);
    return modelReply({content:"原生会话追问已回答"});
  }
  if(!content.includes("OSA_WORK ") || !names.includes("osa_work")) return modelReply({content:"测试会话"});
  if(content.includes(compatibility)) {
    while(!allowResult) await Bun.sleep(75);
    return tool("osa_work","reference",file);
  }
  if(content.includes("确认最小范围")) return report("同步策略已验证");
  return tool("osa_work","ask",question);
}});

function git(...args) {
  const result=spawnSync("git",args,{cwd:project,encoding:"utf8",windowsHide:true});
  assert.equal(result.status,0,result.stderr);
}
async function until(check,label,ms=40_000) {
  const end=Date.now()+ms;
  while(Date.now()<end) {
    const value=check();
    if(value) return value;
    await Bun.sleep(100);
  }
  const log=join(state,"dispatch.log");
  throw Error(label+(existsSync(log)?" · "+readFileSync(log,"utf8").slice(-1000):""));
}
async function shot(page,name) {
  if(!shots) return;
  mkdirSync(shots,{recursive:true});
  await page.screenshot({path:join(shots,name+".png")});
}
const click=(page,name)=>page.getByRole("button",{name,exact:true}).click();
const actionResponse=(page,action)=>page.waitForResponse(response=>
  response.request().method()==="POST" && response.url().endsWith("/actions") &&
  response.request().postDataJSON()?.action===action);
async function saveSetting(page,label) {
  const observed=page.waitForResponse(response=>response.request().method()==="POST" && response.url().endsWith("/api/settings"));
  await click(page,label);
  const result=await observed;
  assert.equal(result.ok(),true,await result.text());
}

function removeFixture(fixture) {
  assert.equal(dirname(fixture),temp);
  assert.ok(basename(fixture).startsWith("osa-web-accept-"));
  if(process.platform!=="win32") {
    rmSync(fixture,{recursive:true,force:true,maxRetries:10,retryDelay:150});
    return;
  }
  // git object files are read-only on Windows. Remove-Item -Force handles them.
  const script=[
    "$ErrorActionPreference='Stop'",
    "$target=[IO.Path]::GetFullPath($env:OSA_BROWSER_FIXTURE)",
    "$parent=[IO.Path]::GetFullPath($env:OSA_BROWSER_FIXTURE_PARENT).TrimEnd('\\')",
    "if ([IO.Path]::GetDirectoryName($target) -ne $parent -or !(Split-Path $target -Leaf).StartsWith('osa-web-accept-')) { throw 'Unexpected fixture path' }",
    "if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }",
  ].join("\n");
  const result=spawnSync("pwsh.exe",["-NoLogo","-NoProfile","-NonInteractive",
    "-EncodedCommand",Buffer.from(script,"utf16le").toString("base64")],{
    env:{...browserEnv,OSA_BROWSER_FIXTURE:fixture,OSA_BROWSER_FIXTURE_PARENT:temp},
    encoding:"utf8",windowsHide:true,timeout:20_000,
  });
  assert.equal(result.status,0,result.stderr);
}

try {
  mkdirSync(project);mkdirSync(profile);mkdirSync(reference);
  writeFileSync(file,"WEB_REFERENCE_OK\n");
  git("init");
  writeFileSync(join(project,"README.md"),"Browser acceptance fixture\n");
  git("add","README.md");
  git("-c","user.name=OSA fixture","-c","user.email=fixture@localhost","-c","commit.gpgsign=false","commit","-m","Baseline");
  store.run("project",{name:"music",root:project});
  store.run("project.settings",{project:"music",permissions:{
    readRoots:[reference],commands:{"export-check":{executable:process.execPath,args:["run","poc/check.mjs"]}},
  }});
  writeFileSync(join(profile,"config.yml"),JSON.stringify({
    startup:{setupWizard:false,checkUpdate:false},update:{auto:false},
    modelRoles:{default:"fixture/local"},mcp:{shared:false,enableProjectConfig:false},
    task:{crossInstance:false},retry:{enabled:false},
  }));
  writeFileSync(join(profile,"models.yml"),JSON.stringify({providers:{fixture:{
    api:"openai-completions",baseUrl:model.url.origin+"/v1",apiKey:"local fixture",
    models:[{id:"local",name:"Fixture",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
  }}}));
  writeFileSync(wrapper,[
    "const original=globalThis.fetch;",
    "globalThis.fetch=(input,init)=>{if(new URL(input.url??input).origin!=="+JSON.stringify(model.url.origin)+") throw Error('Local fixture only');return original(input,{...init,redirect:'error'});};",
    "process.argv[1]="+JSON.stringify(omp)+";",
    "const {runCli}=await import("+JSON.stringify(pathToFileURL(omp).href)+");",
    "await runCli(process.argv.slice(2));",
  ].join("\n"));
  const essential=/^(path|pathext|systemroot|systemdrive|windir|comspec)$/i;
  for(const key of Object.keys(process.env)) if(!essential.test(key)) delete process.env[key];
  Object.assign(process.env,{
    HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root,
    PI_CODING_AGENT_DIR:profile,OMP_DAEMON_DIR:join(root,"daemon"),OMP_DAEMON_IDLE_EXIT_GRACE_MS:"250",
    OSA_HOME:state,OSA_OMP_CLI:wrapper,PI_AUTO_QA:"0",PI_NOTIFICATIONS:"off",
  });
  const {PtySession}=await import(pathToFileURL(join(modules,"@oh-my-pi","pi-natives","native","index.js")).href);
  app=await startWorkbench({store,command:[process.execPath,wrapper],entry,assets:join(repo,"web-dist"),openNative:({id})=>{
    assert.equal(store.run("show",{id}).presence,"offline");
    tty=new PtySession();
    ttyExit=tty.startArgv({application:process.execPath,cwd:root,env:process.env,cols:140,rows:42,
      timeoutMs:55_000,args:[entry,"worker",id]},
    (error,chunk)=>{terminal=(terminal+(error || chunk)).slice(-16000);})
      .then(result=>{ttyEnded=true;return result;});
  }});
  assert.equal((await fetch(app.origin+"/api/board")).status,401);
  assert.equal((await fetch(app.origin+"/api/login",{
    method:"POST",headers:{"Content-Type":"application/json",Origin:"http://localhost:65530"},body:"{}",
  })).status,403);
  browser=await chromium.launchPersistentContext(join(root,"browser-profile"),{
    executablePath:chrome,headless:true,env:browserEnv,viewport:{width:1440,height:940},chromiumSandbox:true,
  });
  const context=browser;
  let page=await context.newPage();
  const clientErrors=[];
  const observe=p=>p.on("pageerror",error=>clientErrors.push(error.message));
  observe(page);
  await page.goto(app.url);
  await page.getByRole("heading",{name:"工单看板"}).waitFor();
  console.log("PASS authenticated browser opens workbench");
  assert.equal(new URL(page.url()).hash.includes("token"),false);
  await click(page,"设置");
  await click(page,"项目权限");
  await page.getByLabel("写入范围",{exact:true}).selectOption("worktree");
  await saveSetting(page,"保存项目权限");
  await until(()=>store.run("projects")[0].settings.permissions.write==="worktree","approved project writes saved from browser");
  await shot(page,"project-settings");
  console.log("PASS browser saves project settings");
  await click(page,"看板");

  page.on("request",request=>{
    if(request.method()==="POST" && new URL(request.url()).pathname==="/api/dispatch") submission=request.postDataJSON();
  });
  let reportLost;
  const lostResponse=new Promise(resolve=>{reportLost=resolve;});
  await page.route(app.origin+"/api/dispatch",async route=>{
    const reply=await route.fetch();
    await route.abort();
    reportLost(reply.status());
  },{times:1});
  await click(page,"新建并派工");
  await page.getByLabel("目标和验收条件",{exact:true}).fill("WEB_ACCEPTANCE 验证导出并确认同步范围");
  await click(page,"提交并派工");
  assert.equal(await lostResponse,202);
  const originalId=submission?.requestId;
  assert.ok(originalId);
  await page.reload();
  await page.getByRole("heading",{name:"工单看板"}).waitFor();
  await click(page,"新建并派工");
  assert.equal(await page.getByLabel("目标和验收条件",{exact:true}).inputValue(),"WEB_ACCEPTANCE 验证导出并确认同步范围");
  const received=page.waitForResponse(res=>res.url()===app.origin+"/api/dispatch" && res.status()===202);
  await click(page,"重试提交");
  await received;
  assert.equal(submission?.requestId,originalId);
  await page.close();
  allowResult=true;
  const tickets=await until(()=>{
    const jobs=store.run("dispatch.jobs");
    return jobs.length===2 && jobs;
  },"real Router creates two tickets");
  const primary=tickets.find(row=>row.goal===compatibility);
  const secondary=tickets.find(row=>row.goal===discussion);
  assert.ok(primary && secondary);
  console.log("PASS browser submits to real Router with tab closed");
  const delivered=await until(()=>{
    const t=store.run("show",{id:primary.id});
    return t.delivery && t.presence==="offline" && t;
  },"Worker delivers after closing browser tab");
  assert.ok(readFileSync(join(delivered.dir,"poc","check.mjs"),"utf8").includes("WEB_POC_OK"));
  assert.ok(!existsSync(join(project,"poc")));
  assert.ok(store.run("history",{id:primary.id}).some(row=>row.action==="command" && row.detail.name==="export-check"));
  const sameId=delivered.session.id;

  page=await context.newPage();
  observe(page);
  await page.goto(app.origin);
  await page.getByRole("heading",{name:"工单看板"}).waitFor();
  const duplicate=await page.evaluate(async body=>{
    const r=await fetch("/api/dispatch",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    return {status:r.status,body:await r.json()};
  },submission);
  assert.equal(duplicate.status,202);
  assert.deepEqual(duplicate.body.ids,[primary.id,secondary.id]);
  assert.equal(requested,1);
  await page.getByText(compatibility,{exact:true}).first().waitFor();
  await shot(page,"kanban-board");
  await page.getByText(compatibility,{exact:true}).first().click();
  await page.getByText("PoC 验证通过",{exact:true}).last().waitFor();
  await click(page,"打开原生 OMP");
  await until(()=>store.run("show",{id:primary.id}).presence==="online" &&
    stripVTControlCharacters(terminal).includes("Worker "+primary.id),"browser opens existing native session");
  assert.equal(store.run("show",{id:primary.id}).session.id,sameId);
  await Bun.sleep(600);
  tty.write("FOLLOW_UP_WEB\r");
  await until(()=>followUp && stripVTControlCharacters(terminal).includes("原生会话追问已回答"),"native conversation continuation");
  assert.match(followUp,/PoC 验证通过/);
  tty.write("/quit\r");
  assert.equal((await ttyExit).exitCode,0);
  await click(page,"OMP 会话");
  await page.getByText("原生会话追问已回答",{exact:true}).waitFor();
  assert.equal(await page.getByText(/OSA_WORK /).count(),0);
  const acceptance=actionResponse(page,"accept");
  await click(page,"验收 V1");
  const accepted=await acceptance;
  assert.equal(accepted.ok(),true,await accepted.text());
  await until(()=>store.run("show",{id:primary.id}).phase==="accepted","approve current result from browser");

  await page.keyboard.press("Escape");
  await page.getByRole("region",{name:"已完成"}).getByText(compatibility,{exact:true}).waitFor();
  await page.getByText(discussion,{exact:true}).first().click();
  await page.getByText(question,{exact:true}).first().waitFor();
  await click(page,"答复并继续");
  const answer=page.getByRole("textbox",{name:/答复/}).first();
  await answer.fill("确认最小范围");
  const answering=actionResponse(page,"answer");
  await page.getByRole("button",{name:"答复并继续",exact:true}).last().click();
  const answered=await answering;
  assert.equal(answered.ok(),true,await answered.text());
  await until(()=>store.run("show",{id:secondary.id}).delivery,"browser answer wakes original ticket");
  assert.equal(store.run("show",{id:secondary.id}).decisions.at(-1).text,"确认最小范围");
  await click(page,"要求返工");
  await page.getByRole("textbox",{name:"反馈内容"}).fill("补一条边界说明");
  const feedback=actionResponse(page,"feedback");
  await click(page,"提交反馈");
  assert.equal((await feedback).ok(),true);
  assert.equal(store.run("show",{id:secondary.id}).delivery,null);
  await page.keyboard.press("Escape");
  await click(page,"设置");
  await click(page,"项目权限");
  await page.getByLabel("写入范围",{exact:true}).selectOption("readonly");
  await saveSetting(page,"保存项目权限");
  await until(()=>store.run("show",{id:secondary.id}).access.write==="readonly","browser tightening reaches existing ticket");
  assert.throws(()=>store.run("grant",{id:secondary.id,path:"denied.txt"}));

  await click(page,"工作目录");
  await page.getByLabel("分支前缀",{exact:true}).fill("codex/workbench-");
  await saveSetting(page,"保存工作目录");
  await until(()=>store.run("projects")[0].settings.branchPrefix==="codex/workbench-","browser saves work directory preferences");
  await click(page,"派工规则");
  await page.getByLabel("拆单规则",{exact:true}).selectOption("together");
  await saveSetting(page,"保存派工规则");
  await until(()=>store.run("projects")[0].policy.split==="together","browser saves dispatch preferences");
  await click(page,"通知");
  await page.getByLabel("通知范围",{exact:true}).selectOption("blocked");
  await saveSetting(page,"保存通知");
  await until(()=>store.run("policy.show").values.notify==="blocked","browser saves personal preferences");

  const {id:unsettled}=store.run("create",{project:"music",goal:"中断核对演练"});
  store.run("run",{id:unsettled});
  const launcher={kind:"launcher",pid:process.pid};
  const reservation=store.run("reserve",{id:unsettled},launcher);
  const binding={token:reservation.token,pid:process.pid,launcher:process.pid,sid:"fixture-interrupted",
    file:join(root,"fixture-interrupted.jsonl"),cwd:reservation.ticket.dir};
  store.run("bind",{id:unsettled},{...binding,kind:"launch-child"});
  store.run("claim",{id:unsettled},{...binding,kind:"worker"});
  store.run("exit",{id:unsettled,clean:false},{...launcher,token:reservation.token});
  assert.equal(store.run("show",{id:unsettled}).phase,"check");
  await click(page,"看板");
  await page.getByRole("region",{name:"待我处理"}).getByText("中断核对演练",{exact:true}).waitFor();
  assert.deepEqual(clientErrors,[]);
  console.log("PASS browser settings, real Router dispatch and stable replay, closed-tab PoC, same native session and follow-up, answer, acceptance, feedback, and live permissions tightening and reconciliation visibility");
} finally {
  allowResult=true;
  if(tty && !ttyEnded && tty.pid()) tty.kill();
  await ttyExit;
  await browser?.close();
  await app?.close();
  model.stop(true);
  store.close();
  await Bun.sleep(4500);
}
