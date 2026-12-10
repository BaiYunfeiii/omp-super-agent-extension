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
import {routers,routerMessages} from "../src/routers.mjs";
import {mainRouterId} from "../src/main-router.mjs";
import {closeRouters} from "./close-routers.mjs";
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
let waitingOnGateway=false, finishOffline=false;
let routerWaiting=false,routerContinue=false;
const automatic={goal:"AUTO_PTY_ACCEPTANCE",turns:0,advance:false,complete:false};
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
  if(names.includes("osa_work") && last.role==="user" && content.includes("AUTO_FOLLOWUP"))
    return modelReply({content:JSON.stringify(messages).includes("AUTO_DELIVERY")?"AUTO_CONTEXT_OK":"MISSING"});
  if(names.includes("osa_work") && last.role==="user" && content.includes("OSA_WORK ") && content.includes(automatic.goal)) {
    automatic.turns++;
    while(!automatic.advance) await Bun.sleep(75);
    return tool("osa_work","progress","AUTO_OFFLINE_CHECKPOINT");
  }
  if(names.includes("osa_work") && last.role==="tool" && content.includes("AUTO_OFFLINE_CHECKPOINT") &&
    !JSON.stringify(messages).includes("AUTO_DELIVERY")) {
    while(!automatic.complete) await Bun.sleep(75);
    return report("AUTO_DELIVERY");
  }
  if(last.role==="tool" && names.includes("osa_work")) {
    if(content.includes("WEB_REFERENCE_OK")) return tool("osa_work","write",{
      path:"poc/check.mjs",content:'console.log("WEB_POC_OK");\n',
    });
    if(content.includes("poc/check.mjs") && content.includes("digest")) return tool("osa_work","check","export-check");
    if(content.includes("WEB_POC_OK")) return report("PoC 验证通过");
  }
  if(last.role!=="user") return modelReply({content:"已记录"});
  if(names.includes("osa_route") && content.includes("MAIN_CONTEXT"))
    return modelReply({content:"MAIN_DISCUSSION_SAVED"});
  if(names.includes("osa_route") && content.includes("MANAGED_SLOW")) {
    routerWaiting=true;
    while(!routerContinue) await Bun.sleep(75);
    return modelReply({content:"ROUTER_STILL_ALIVE"});
  }
  if(names.includes("osa_route") && content.includes("MANAGED_DISPATCH"))
    return tool("osa_route","delegate",{goals:["MANAGED_RESULT"]});
  if(names.includes("osa_route") && content.includes("MANAGED_FOLLOWUP"))
    return modelReply({content:JSON.stringify(messages).includes("ROUTER_STILL_ALIVE")?"ROUTER_HISTORY_OK":"MISSING"});
  if(names.includes("osa_work") && content.includes("MANAGED_RESULT")) return report("MANAGED_DELIVERED");
  if(names.includes("osa_route") && content.includes("WEB_ACCEPTANCE")) {
    requested++;
    assert.deepEqual(names,["osa_route"]);
    assert.ok(JSON.stringify(messages).includes("MAIN_DISCUSSION_SAVED"),"board dispatch must use the main conversation");
    return tool("osa_route","delegate",{goals:[compatibility,discussion]});
  }
  if(names.includes("osa_work") && content.includes("FOLLOW_UP_WEB")) {
    followUp=JSON.stringify(messages);
    return modelReply({content:"原生会话追问已回答"});
  }
  if(names.includes("osa_work") && content.includes("GATEWAY_LONG_TASK")) {
    waitingOnGateway=true;
    while(!finishOffline) await Bun.sleep(75);
    return modelReply({content:"OFFLINE_PROGRESS_OK"});
  }
  if(names.includes("osa_work") && content.includes("AFTER_RECONNECT"))
    return modelReply({content:"RECONNECTED_OK"});
  if(names.includes("osa_work") && content.includes("LOCAL_CONTROL"))
    return modelReply({content:"LOCAL_INPUT_OK"});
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

async function loginURL(gateway) {
  const reader=gateway.stdout.getReader();
  let text="";
  try {
    while(!text.includes("\n")) {
      const {done,value}=await reader.read();
      assert.ok(!done,"isolated Gateway exited before login");
      text+=Buffer.from(value).toString();
    }
  } finally {reader.releaseLock();}
  return text.split("\n")[0].trim();
}

// ConPTY sometimes repaints just the changed status cells. Check the actual
// editor seen by the browser, without submitting a message to the model.
async function takeInput(local,screen) {
  local.write("\x07");
  const probe="z9Q";
  const visible=screen.filter({hasText:probe});
  for(let attempt=0;attempt<12;attempt++) {
    local.write(probe);
    if(await visible.waitFor({timeout:600}).then(()=>true,()=>false)) break;
  }
  assert.match(await screen.innerText(),/z9Q/,"CLI can edit the live terminal");
  local.write("\x7f".repeat(36));
  await visible.waitFor({state:"hidden"});
}

// Use a separate, brand new store so only our own dispatcher can win this claim.
// Kill only the two child handles started here, never a PID read from a ticket.
async function verifyAutomaticWorker(context,PtySession,observe) {
  const home=join(root,"auto-state"),dir=join(root,"auto-project");
  mkdirSync(dir);
  const isolated=openStore(home),env={...process.env,OSA_HOME:home};
  isolated.run("project",{name:"auto",root:dir});
  const {ids:[id]}=isolated.run("delegate",{
    project:"auto",requestId:"auto-fixture",request:automatic.goal,goals:[automatic.goal],
  },{kind:"local",actor:"router",source:"model"});
  const ticket=()=>isolated.run("show",{id});
  const identity=()=>{
    const t=ticket();
    return {pid:t.owner?.pid,launcher:t.owner?.launcher,sid:t.session?.id,attempts:t.assignments.length};
  };
  const start=(...args)=>Bun.spawn([process.execPath,entry,...args],{
    cwd:root,env,stdout:args[0]==="web"?"pipe":"ignore",stderr:"inherit",windowsHide:true,
  });
  const kill=async child=>{
    if(!child) return;
    if(child.exitCode===null && !child.signalCode) child.kill("SIGKILL");
    await child.exited;
  };
  let gateway,page,local,localExit,output="";
  const dispatcher=start("dispatch");
  const terminal=()=>page.getByRole("region",{name:"OMP 网页终端"});
  async function open() {
    gateway=start("web","--no-open");
    page=await context.newPage();
    observe(page);
    await page.goto(await loginURL(gateway));
    await page.getByRole("region",{name:"执行中"}).getByText(automatic.goal,{exact:true}).click();
    await click(page,"打开网页终端");
    await terminal().getByText("可输入",{exact:true}).waitFor();
    await terminal().locator(".xterm-rows").filter({hasText:automatic.goal}).waitFor();
  }
  async function send(line) {
    await terminal().locator(".xterm-helper-textarea").focus();
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  }
  try {
    await until(()=>automatic.turns && ticket().pending.some(job=>job.state==="running"),"automatic Worker running");
    const before=identity();
    assert.ok(before.pid && before.sid && before.launcher && before.attempts===1);
    assert.equal(ticket().assignments[0].mode,"pty");
    assert.notEqual(before.launcher,dispatcher.pid);
    await open();
    assert.deepEqual(identity(),before);
    local=new PtySession();
    localExit=local.startArgv({application:process.execPath,cwd:root,env,cols:140,rows:42,
      timeoutMs:60000,args:[entry,"worker",id]},(error,chunk)=>{output=(output+(error || chunk)).slice(-64000);});
    await until(()=>output.includes("[OSA 只读") && stripVTControlCharacters(output).includes(automatic.goal),
      "CLI observes live automatic Worker");
    local.write("\x07");
    await until(()=>output.split("[OSA 只读").length>=3,"CLI cannot steal writer");
    local.write("DENIED_DRAFT");
    await click(page,"释放输入权");
    await terminal().getByText("只读",{exact:true}).waitFor();
    // Exercise real keyboard input while the model is still blocked. Leave
    // nothing queued for the next turn, and verify the earlier reader wrote nothing.
    const draft="INFLIGHT_DRAFT";
    const screen=terminal().locator(".xterm-rows");
    await takeInput(local,screen);
    local.write(draft);
    await screen.filter({hasText:draft}).waitFor();
    assert.doesNotMatch(await screen.innerText(),/DENIED_DRAFT/);
    local.write("\x7f".repeat(draft.length));
    await screen.filter({hasText:draft}).waitFor({state:"hidden"});
    local.write("\x1d");
    assert.equal((await localExit).exitCode,0);
    local=null;
    await click(page,"申请输入权");
    await terminal().getByText("可输入",{exact:true}).waitFor();
    assert.deepEqual(identity(),before);
    assert.equal(dispatcher.exitCode,null,"fixture dispatcher must still be alive before fault injection");
    await kill(gateway);gateway=null;
    await kill(dispatcher);
    await page.close();
    automatic.advance=true;
    await until(()=>ticket().checkpoint==="AUTO_OFFLINE_CHECKPOINT","offline Worker advances after both parents die");
    assert.deepEqual(identity(),before);
    // Queue directly without starting another dispatcher. Only the recovered
    // observer can launch this independent ticket while Web is still down.
    const other=join(root,"auto-other");
    mkdirSync(other);
    isolated.run("project",{name:"other",root:other});
    const {ids:[next]}=isolated.run("delegate",{
      project:"other",requestId:"observer-recovery",request:"MANAGED_RESULT",goals:["MANAGED_RESULT"],
    },{kind:"local",actor:"router",source:"model"});
    await until(()=>isolated.get(next).delivery?.summary==="MANAGED_DELIVERED","replacement dispatcher picks up next job");
    assert.equal(isolated.get(next).assignments.length,1);
    assert.equal(isolated.get(next).assignments[0].mode,"pty");
    console.log("PASS replacement dispatcher handles a second ticket while Gateway remains down");
    await open();
    await terminal().locator(".xterm-rows").filter({hasText:"AUTO_OFFLINE_CHECKPOINT"}).waitFor();
    assert.deepEqual(identity(),before);
    await shot(page,"automatic-worker-reconnected");
    automatic.complete=true;
    await until(()=>ticket().delivery?.summary==="AUTO_DELIVERY" && !ticket().pending.length,"deliver while attached");
    await until(()=>isolated.db.query("SELECT busy FROM worker_runtime JOIN owners USING(token) WHERE id=?").get(id)?.busy===0,
      "attached automatic Worker stays available after the turn settles");
    await terminal().locator(".xterm-rows").filter({hasText:"已记录"}).waitFor();
    await send("AUTO_FOLLOWUP");
    await terminal().locator(".xterm-rows").filter({hasText:"AUTO_CONTEXT_OK"}).waitFor();
    assert.equal(automatic.turns,1);
    assert.deepEqual(identity(),before);
    await send("/quit");
    await until(()=>ticket().presence==="offline","quit releases automatic Worker");
    assert.equal(ticket().delivery.summary,"AUTO_DELIVERY");
    console.log("PASS live automatic PTY, CLI input handoff, Gateway and dispatcher SIGKILL, offline progress, same screen and follow-up",before);
  } catch(error) {
    const t=ticket();
    console.error("Automatic fixture",identity(),t.phase,t.presence,t.reason,t.pending.map(job=>job.state));
    console.error("CLI tail",stripVTControlCharacters(output).slice(-500));
    if(page && !page.isClosed()) console.error((await page.locator("body").innerText()).slice(-1600));
    throw error;
  } finally {
    automatic.advance=automatic.complete=true;
    if(local?.pid()) local.kill();
    await localExit;
    await page?.close();
    await kill(gateway);
    await kill(dispatcher);
    if(ticket().presence==="online") {
      isolated.run("stop",{id});
      await until(()=>ticket().presence!=="stopping","isolated Worker cleanup",15000);
    }
    isolated.close();
  }
}

// The browser and loopback model stay alive while only the actual Gateway is killed.
async function verifyGateway(context,id,PtySession,observe) {
  let gateway, local, localExit, localOutput="";
  const ticket=()=>store.run("show",{id});
  const identity=()=>({pid:ticket().owner?.pid,launcher:ticket().owner?.launcher,sid:ticket().session.id});
  const original=ticket().session.id;
  async function stop() {
    if(!gateway) return;
    gateway.kill("SIGKILL");
    await gateway.exited;
    gateway=null;
  }
  async function connect() {
    gateway=Bun.spawn([process.execPath,entry,"web","--no-open"],{
      cwd:root,env:process.env,stdout:"pipe",stderr:"inherit",
    });
    const page=await context.newPage();
    observe(page);
    await page.goto(await loginURL(gateway));
    await page.getByRole("region",{name:"已完成"}).getByText(compatibility,{exact:true}).click();
    await click(page,"打开网页终端");
    await page.getByText("可输入",{exact:true}).waitFor({timeout:45_000});
    return page;
  }
  const screen=(page,marker)=>page.locator(".xterm-rows").filter({hasText:marker}).waitFor();
  async function send(page,line) {
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  }
  try {
    let page=await connect();
    await until(()=>ticket().presence==="online","hosted OMP binds");
    const before=identity();
    assert.ok(before.pid && before.launcher && before.sid===original);
    await send(page,"GATEWAY_LONG_TASK");
    await until(()=>waitingOnGateway,"real OMP started slow request");
    await stop();
    finishOffline=true;
    await until(()=>store.run("transcript",{id}).messages.some(m=>m.role==="assistant" &&
      m.text.includes("OFFLINE_PROGRESS_OK")),"Worker saves response while Gateway is dead");
    assert.deepEqual(identity(),before);
    await page.close();
    page=await connect();
    await screen(page,"OFFLINE_PROGRESS_OK");
    assert.deepEqual(identity(),before);
    await send(page,"AFTER_RECONNECT");
    await screen(page,"RECONNECTED_OK");
    await shot(page,"gateway-reconnected");
    console.log("PASS killed osa web, offline OMP progress, restored screen and follow-up",before);

    local=new PtySession();
    localExit=local.startArgv({application:process.execPath,cwd:root,env:process.env,cols:140,rows:42,
      timeoutMs:55_000,args:[entry,"worker",id]},(error,chunk)=>{
      localOutput=(localOutput+(error || chunk)).slice(-64000);
    });
    await until(()=>stripVTControlCharacters(localOutput).includes("RECONNECTED_OK"),"CLI joins existing screen");
    assert.match(localOutput,/只读/);
    await click(page,"释放输入权");
    await page.getByRole("region",{name:"OMP 网页终端"}).getByText("只读",{exact:true}).waitFor();
    await takeInput(local,page.locator(".xterm-rows"));
    local.write("LOCAL_CONTROL\r");
    await screen(page,"LOCAL_INPUT_OK");
    local.write("\x1d");
    assert.equal((await localExit).exitCode,0);
    local=null;
    await click(page,"申请输入权");
    await page.getByText("可输入",{exact:true}).waitFor();
    const detail=page.url();
    await page.close();
    page=await context.newPage();
    observe(page);
    await page.goto(detail);
    await click(page,"打开网页终端");
    await page.getByText("可输入",{exact:true}).waitFor();
    await screen(page,"LOCAL_INPUT_OK");
    assert.deepEqual(identity(),before);
    await send(page,"/quit");
    await until(()=>ticket().presence==="offline","explicit quit releases hosted OMP");
    console.log("PASS browser and local input transfer, detach and reattach, clean quit");

    await click(page,"断开终端");
    await click(page,"打开网页终端");
    await page.getByText("可输入",{exact:true}).waitFor({timeout:45_000});
    assert.equal(identity().sid,original);
    assert.notEqual(identity().pid,before.pid);
    // Wait for the poll that observes the new bind before submitting a revisioned action.
    await page.waitForResponse(r=>r.url().endsWith("/api/tickets/"+id) && r.status()===200);
    const reopen=actionResponse(page,"reopen");
    await click(page,"重开工单");
    assert.ok((await reopen).ok());
    await click(page,"停止工单");
    const stopped=actionResponse(page,"stop");
    await click(page,"确认");
    assert.ok((await stopped).ok());
    await until(()=>ticket().phase==="stopped" && ticket().presence==="offline","stop closes hosted OMP");
    await page.close();
    console.log("PASS clean resume with original session, stop releases hosted Worker");
  } finally {
    finishOffline=true;
    if(local?.pid()) local.kill();
    await localExit;
    await stop();
    // A failed assertion must not leave this fixture's detached OMP holding its files.
    if(ticket().presence==="online") {
      store.run("stop",{id});
      await until(()=>!ticket().owner || ticket().presence==="unknown","fixture Worker stopped",5000);
    }
  }
}

async function verifyRouter(context,observe) {
  let gateway,page;
  const current=()=>routers(store).find(row=>row.name==="持续协调");
  async function open() {
    gateway=Bun.spawn([process.execPath,entry,"web","--no-open"],{cwd:root,env:process.env,stdout:"pipe",stderr:"inherit"});
    page=await context.newPage();
    observe(page);
    await page.goto(await loginURL(gateway));
    await click(page,"Router");
    if(current()) await page.getByRole("button",{name:/持续协调/}).click();
  }
  async function stop() {
    if(gateway) {gateway.kill("SIGKILL");await gateway.exited;gateway=null;}
  }
  async function send(line) {
    await page.getByText("可输入",{exact:true}).waitFor({timeout:45_000});
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  }
  try {
    await open();
    await click(page,"新建 Router");
    await page.getByLabel("会话名称",{exact:true}).fill("持续协调");
    await page.getByLabel("项目范围",{exact:true}).selectOption("music");
    await click(page,"创建并打开");
    await page.getByText("可输入",{exact:true}).waitFor({timeout:45_000});
    const empty=current();
    await click(page,"重新启动");
    await click(page,"确认重启");
    await until(()=>current().presence==="online" && current().runId!==empty.runId,"empty Router restart");
    assert.equal(current().sid,empty.sid);
    await click(page,"打开网页终端");
    await send("MANAGED_SLOW");
    await until(()=>routerWaiting,"interactive Router begins");
    const first=current();
    assert.ok(first.sid && first.pid && first.runId);
    await stop();
    routerContinue=true;
    await until(()=>routerMessages(store,first.id).some(m=>m.text.includes("ROUTER_STILL_ALIVE")),"offline Router output");
    await page.close();
    await open();
    await click(page,"打开网页终端");
    await page.locator(".xterm-rows").filter({hasText:"ROUTER_STILL_ALIVE"}).waitFor();
    assert.equal(current().pid,first.pid);
    assert.equal(current().sid,first.sid);
    assert.equal(current().runId,first.runId);
    await send("/osa run music MANAGED_DISPATCH");
    const ticket=await until(()=>current().tickets[0],"managed dispatch links ticket");
    await until(()=>current().phase==="idle","Router idle after dispatch");
    await shot(page,"managed-router");
    await click(page,"退出进程");
    await click(page,"确认退出");
    await until(()=>current().presence==="offline","Router exits independently");
    await until(()=>store.get(ticket).delivery?.summary==="MANAGED_DELIVERED","Worker delivers after Router exit");
    await page.reload();
    await click(page,"打开网页终端");
    await send("MANAGED_FOLLOWUP");
    await page.locator(".xterm-rows").filter({hasText:"ROUTER_HISTORY_OK"}).waitFor();
    assert.equal(current().sid,first.sid);
    assert.notEqual(current().runId,first.runId);
    assert.deepEqual(current().tickets,[ticket]);
    await send("/quit");
    await until(()=>current().presence==="offline","Router quit");
    console.log("PASS persistent Router survives Gateway loss, links dispatch, exits independently and resumes history");
  } catch(error) {
    if(page && !page.isClosed()) console.error((await page.locator("body").innerText()).slice(-2400));
    throw error;
  } finally {
    routerContinue=true;
    await page?.close();
    await stop();
    // The outer fixture requests a cooperative exit via closeRouters().
  }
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
  await verifyAutomaticWorker(context,PtySession,observe);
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
  await click(page,"Router");
  const primaryRouter=()=>routers(store).find(row=>row.id===mainRouterId(store));
  assert.equal(primaryRouter().name,"主 Router");
  await click(page,"打开网页终端");
  await page.getByText("可输入",{exact:true}).waitFor({timeout:45_000});
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("MAIN_CONTEXT");
  await page.keyboard.press("Enter");
  await page.locator(".xterm-rows").filter({hasText:"MAIN_DISCUSSION_SAVED"}).waitFor();
  const mainIdentity=primaryRouter();
  assert.ok(mainIdentity.sid && mainIdentity.pid);
  const consoleClient=new PtySession();
  let snapshot="";
  const detached=consoleClient.startArgv({application:process.execPath,cwd:root,env:process.env,
    cols:120,rows:38,timeoutMs:30000,args:[entry,"router"]},(error,data)=>{snapshot+=error || data;});
  try {
    await until(()=>snapshot.includes("MAIN_DISCUSSION_SAVED"),"bare osa router attaches to the main session");
    assert.match(snapshot,/只读/);
    assert.equal(primaryRouter().runId,mainIdentity.runId);
  } finally {
    consoleClient.write("\x1d");
    assert.equal((await detached).exitCode,0);
  }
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
  const tickets=await until(()=>{
    const jobs=store.run("dispatch.jobs");
    return jobs.length===2 && jobs;
  },"real Router creates two tickets");
  const primary=tickets.find(row=>row.goal===compatibility);
  const secondary=tickets.find(row=>row.goal===discussion);
  assert.ok(primary && secondary);
  assert.equal(primaryRouter().sid,mainIdentity.sid);
  assert.equal(primaryRouter().pid,mainIdentity.pid);
  assert.deepEqual(primaryRouter().tickets.sort(),[primary.id,secondary.id].sort());
  console.log("PASS browser submits to real Router with tab closed");
  // Disconnect a real terminal during the first automatic turn. It must
  // finish the PoC without another assignment or anyone draining the screen.
  const active=await context.newPage();
  observe(active);
  await active.goto(app.origin);
  await active.getByRole("region",{name:"执行中"}).getByText(compatibility,{exact:true}).click();
  await click(active,"打开网页终端");
  await active.getByRole("region",{name:"OMP 网页终端"}).getByText("可输入",{exact:true}).waitFor();
  const attached=store.run("show",{id:primary.id});
  assert.equal(attached.assignments.length,1);
  assert.equal(attached.assignments[0].mode,"pty");
  await active.close();
  allowResult=true;
  const delivered=await until(()=>{
    const t=store.run("show",{id:primary.id});
    return t.delivery && t.presence==="offline" && t;
  },"Worker delivers after closing browser tab");
  assert.equal(delivered.assignments.length,1);
  assert.equal(delivered.session.id,attached.session.id);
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
  await page.close();
  await app.close();
  app=null;
  await verifyGateway(context,primary.id,PtySession,observe);
  await verifyRouter(context,observe);
  assert.deepEqual(clientErrors,[]);
  console.log("PASS browser settings, real Router dispatch and stable replay, closed-tab PoC, same native session and follow-up, answer, acceptance, feedback, and live permissions tightening and reconciliation visibility");
} finally {
  allowResult=true;
  if(tty && !ttyEnded && tty.pid()) tty.kill();
  await ttyExit;
  await browser?.close();
  await app?.close();
  await closeRouters(store);
  model.stop(true);
  store.close();
  await Bun.sleep(4500);
}
