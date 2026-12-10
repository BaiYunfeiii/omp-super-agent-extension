// Browser coverage for navigation and session metadata. Live OMP is exercised by workbench-browser.mjs.
import assert from "node:assert/strict";
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {basename,dirname,join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {chromium} from "playwright-core";
import {openStore} from "../src/store.mjs";
import {startWorkbench} from "../src/web-server.mjs";
import {newRouter} from "../src/sessions.mjs";

const executablePath=[process.env.CHROME_PATH,"C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(p=>p && existsSync(p));
assert.ok(executablePath,"请设置 CHROME_PATH");
const temp=resolve(tmpdir()),root=mkdtempSync(join(temp,"osa-agent-pages-"));
const repo=resolve(import.meta.dir,".."),project=join(root,"project");
const store=openStore(join(root,"state"));
let app,browser;
try {
  mkdirSync(project);
  store.run("project",{name:"music",root:project});
  const {id}=store.run("create",{project:"music",goal:"整理练习记录"});
  const launcher={kind:"launcher",pid:process.pid};
  const {token,ticket}=store.run("reserve",{id},launcher);
  const file=join(root,"history.jsonl"),sid="fixture-worker-session";
  writeFileSync(file,[{type:"session",id:sid,cwd:ticket.dir},...Array.from({length:48},(_,i)=>({
    type:"message",message:{role:i%2?"assistant":"user",content:"消息 "+i},
  }))].map(row=>JSON.stringify(row)).join("\n")+"\n");
  store.run("bind",{id},{kind:"launch-child",launcher:process.pid,pid:process.pid,token,sid,file,cwd:ticket.dir});
  store.run("exit",{id,clean:true},{...launcher,token});
  const alternate=newRouter(store,{name:"跨项目协调",project:""});
  const scoped=newRouter(store,{name:"声练计划",project:"music"});
  store.run("listener.register",{source:"music-im",project:"music",spaces:["room"],actors:["me"]});
  app=await startWorkbench({store,assets:join(repo,"web-dist"),entry:join(repo,"bin/osa.mjs"),command:[process.execPath]});
  browser=await chromium.launchPersistentContext(join(root,"chrome"),{
    executablePath,headless:true,chromiumSandbox:true,viewport:{width:1366,height:850},
  });
  const page=await browser.newPage(),errors=[];
  page.setDefaultTimeout(8000);
  page.on("pageerror",e=>errors.push(e.message));
  page.on("console",msg=>{
    if(msg.type()==="error" && !msg.location().url.endsWith("/favicon.ico"))
      errors.push(msg.location().url+" "+msg.text());
  });
  const button=name=>page.getByRole("button",{name,exact:true});
  const click=name=>button(name).click();
  const heading=name=>page.getByRole("heading",{name,exact:true}).first().waitFor();
  const visible=name=>page.getByText(name,{exact:true}).first().waitFor();
  async function checkWidth(name) {
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),name+" overflows");
    if(process.env.OSA_WEB_SCREENSHOTS)
      await page.screenshot({path:join(process.env.OSA_WEB_SCREENSHOTS,name+".png"),fullPage:true});
  }
  await page.goto(app.url);
  await heading("工单看板");
  assert.equal(await page.title(),"Agent 工作台");
  await click("Router");
  await heading("主 Router");
  assert.equal(await button("归档").count(),0);
  await checkWidth("router-overview");
  await click("外部来源");
  const route=page.getByLabel("music-im 的处理方式");
  assert.equal(await route.inputValue(),"");
  await route.selectOption(scoped.id);
  const saved=page.waitForResponse(r=>r.url().endsWith("/api/router-sources") && r.request().method()==="POST");
  await click("保存");
  assert.equal((await saved).ok(),true);
  await click("完成");
  await click("外部来源");
  assert.equal(await route.inputValue(),scoped.id);
  await click("完成");
  await page.getByRole("button",{name:/跨项目协调/}).click();
  await click("设为主 Router");
  await click("确认设为主 Router");
  await button("设为主 Router").waitFor({state:"detached"});
  await page.getByRole("button",{name:/声练计划/}).click();
  assert.equal(await button("设为主 Router").count(),0);
  await click("看板");
  await click("Router");
  await heading("跨项目协调");
  assert.equal(store.db.query("SELECT value FROM session_preferences WHERE key='mainRouter'").get().value,alternate.id);
  await page.getByRole("button",{name:/声练计划/}).click();
  await heading("声练计划");
  await click("重命名");
  await page.getByLabel("会话名称",{exact:true}).fill("声练周计划");
  await click("保存名称");
  await heading("声练周计划");
  await click("收藏");
  await button("取消收藏").waitFor();
  await click("归档");
  await button("取消归档").waitFor();
  await click("会话管理");
  await heading("会话管理");
  await page.getByLabel("按状态筛选").selectOption("archived");
  await heading("声练周计划");
  await click("取消归档");
  await button("归档").waitFor();
  await page.getByLabel("按状态筛选").selectOption("favorite");
  await heading("声练周计划");
  await page.getByLabel("按状态筛选").selectOption("all");
  await page.getByLabel("按角色筛选").selectOption("worker");
  await page.getByLabel("搜索会话").fill(sid);
  await heading("整理练习记录");
  await visible("消息 47");
  assert.equal(await page.getByText("消息 0",{exact:true}).count(),0);
  await click("查看更早对话");
  await visible("消息 0");
  await click("会话信息");
  await visible(sid);
  await click("处理工单");
  await page.getByRole("dialog").waitFor();
  await click("管理 Worker");
  await heading("Worker");
  await click("运行记录");
  await page.getByText(/已退出/).first().waitFor();
  await checkWidth("worker-overview");
  await page.setViewportSize({width:360,height:780});
  await checkWidth("worker-mobile");
  await click("会话管理");
  await heading("会话管理");
  await page.getByLabel("按角色筛选").selectOption("worker");
  await heading("整理练习记录");
  await checkWidth("sessions-mobile");
  await click("看板");
  await heading("工单看板");
  // Exercise old and new Gateway payloads without attaching to a real terminal.
  // The workbench-browser acceptance separately connects to a running OMP.
  let state={presence:"online",mode:"rpc",hosted:false,background:true,hasSession:true};
  await page.route(app.origin+"/api/sessions/"+id,async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),...state}});
  });
  await page.route(app.origin+"/api/tickets/"+id,async route=>{
    const response=await route.fetch(),data=await response.json();
    data.ticket={...data.ticket,...state};
    if(state.mode==="rpc") {
      delete data.ticket.mode;
      delete data.ticket.hosted;
    }
    await route.fulfill({response,json:data});
  });
  await page.getByText("整理练习记录",{exact:true}).first().click();
  const dialog=page.getByRole("dialog");
  const web=dialog.getByRole("button",{name:"打开网页终端",exact:true});
  const native=dialog.getByRole("button",{name:"打开原生 OMP",exact:true});
  for(const [change,label,enabled] of [
    [{},/旧版后台 RPC/,false],
    [{mode:"native",background:false},/独立的本机终端/,false],
    [{mode:"pty",hosted:true,background:true,presence:"unknown"},/会话占用待核对/,false],
    [{presence:"starting",hasSession:false},/Worker 正在启动/,false],
    [{presence:"online"},/可随时接入当前 Worker/,true],
  ]) {
    Object.assign(state,change);
    await dialog.getByText(label).waitFor();
    assert.equal(await web.isEnabled(),enabled);
    assert.equal(await native.isEnabled(),enabled);
  }
  await click("管理 Worker");
  await heading("Worker");
  await page.getByText(/可随时接入当前 Worker/).waitFor();
  assert.ok(await button("打开网页终端").isEnabled());
  Object.assign(state,{mode:"rpc",hosted:false,hasSession:true});
  await page.getByText(/旧版后台 RPC/).waitFor();
  assert.equal(await button("打开网页终端").count(),0);
  console.log("PASS old RPC, native, uncertain and starting owners stay protected; online PTY attaches before history");
  assert.deepEqual(errors,[]);
  assert.equal(store.get(id).goal,"整理练习记录");
  assert.ok(!store.owner(id));
  console.log("PASS main Router selection, source route, rename, favorite, archive, search, history, ticket links and mobile width");
} catch(error) {
  for(const page of browser?.pages() || []) {
    if(!page.isClosed()) console.error(page.url().split("#")[0],(await page.locator("body").innerText()).slice(0,1200));
  }
  throw error;
} finally {
  await browser?.close();
  await app?.close();
  store.close();
  assert.equal(dirname(root),temp);
  assert.ok(basename(root).startsWith("osa-agent-pages-"));
  rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:100});
}
