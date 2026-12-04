// Headless smoke test through the same PowerShell launcher a person uses.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {join,resolve} from "node:path";
import {existsSync,readFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {stripVTControlCharacters} from "node:util";
import {PtySession} from "../.runtime/node_modules/@oh-my-pi/pi-natives/native/index.js";

const repo=resolve(import.meta.dir,".."), run="check-"+randomUUID().slice(0,8);
if(process.argv[2]!=="--host") {
  const parent=resolve(tmpdir()),base=mkdtempSync(join(parent,"osa-demo-smoke-"));
  try {
    process.exitCode=await Bun.spawn([process.execPath,import.meta.path,"--host",...process.argv.slice(2)],{
      env:{...process.env,OSA_DEMO_NO_LATEST:"1",OSA_DEMO_ROOT:base},stdout:"inherit",stderr:"inherit",
    }).exited;
  } finally {
    assert.ok(base.startsWith(join(parent,"osa-demo-smoke-")));
    rmSync(base,{recursive:true,force:true,maxRetries:30,retryDelay:150});
  }
  process.exit(process.exitCode);
}
const shell=process.argv[3]??Bun.which("pwsh")??join(process.env.SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe");
function call(action,...args) {
  const result=Bun.spawnSync(["node",join(import.meta.dir,"control.mjs"),action,"run="+run,"ticket=","quiet=True",...args],
    {cwd:repo,timeout:20000,stdin:"ignore"});
  assert.equal(result.exitCode,0,String(result.stderr));
  return String(result.stdout);
}
const cli=(...args)=>JSON.parse(call("cli",...args));
const show=id=>cli("show",id);
const terminals=[];
function open(action,id) {
  const tty=new PtySession();
  let screen="",ended=false;
  const exit=tty.startArgv({application:shell,cwd:repo,cols:150,rows:42,timeoutMs:140000,
    args:["-NoProfile","-File",join(import.meta.dir,"start.ps1"),"-Action",action,"-Run",run,...(id?["-Ticket",id]:[])]},
    (e,text)=>{screen=(screen+(e||text)).slice(-15000);}).then(r=>{ended=true;return r;});
  terminals.push({tty,exit});
  return {
    send:s=>tty.write(s+"\r"),
    ended:()=>ended, screen:()=>stripVTControlCharacters(screen),
    async wait(label,fn=()=>screen.includes(label)) {
      const deadline=Date.now()+35000;
      while(!fn()) {
        if(ended || Date.now()>deadline)
          throw Error(label+" "+stripVTControlCharacters(screen).slice(-1200));
        await Bun.sleep(220);
      }
    },
    async close() {
      tty.write("/quit\r");
      const r=await exit;
      assert.equal(r.exitCode,0,JSON.stringify(r));
    },
  };
}
console.log("Isolated demo",run);
try {
  call("new");
  assert.ok(JSON.parse(call("status")).online);
  const r=open("router");
  await r.wait("Router");
  r.send("/osa new layout 练习页面布局");
  await r.wait("first ticket",()=>cli("list").length===1);
  r.send("/osa new research 调查音高抖动");
  await r.wait("second ticket",()=>cli("list").length===2);
  r.send("/osa grant T1 layout.txt");
  await r.wait("file grant",()=>show("T1").files.includes("layout.txt"));
  const a=open("worker","T1"), b=open("worker","T2");
  await a.wait("layout connected",()=>show("T1").presence==="online");
  await b.wait("research connected",()=>show("T2").presence==="online");
  r.send("/osa run T1");
  await a.wait("layout question",()=>show("T1").phase==="waiting");
  r.send("/osa run T2");
  await b.wait("research report",()=>show("T2").phase==="review");
  await r.close();
  a.send("/osa hold-answer T1 "+show("T1").question.id+" 全屏");
  await a.wait("choice held",()=>!!show("T1").hold);
  const held=show("T1");
  assert.equal(held.decisions.at(-1).text,"全屏");
  assert.equal(held.pending.length,0);
  assert.ok(!existsSync(join(held.dir,"layout.txt")));
  console.log("PASS choice recorded while Router offline, no wake or file until release");
  a.send("/osa resume T1 "+held.hold.id);
  await a.wait("layout delivery",()=>show("T1").phase==="review");
  const t=show("T1");
  assert.match(readFileSync(join(t.dir,"layout.txt"),"utf8"),/全屏/);
  console.log("PASS two real Workers, Router offline during direct decision, controlled file and read-only report");
  const next=open("router");
  await next.wait("Router");
  next.send("/osa feedback T1 请保留暂停按钮");
  await next.wait("feedback",()=>show("T1").phase==="paused");
  next.send("/osa run T1");
  await a.wait("rework",()=>show("T1").delivery?.version==="V2");
  assert.match(readFileSync(join(t.dir,"layout.txt"),"utf8"),/请保留暂停按钮/);
  next.send("/osa accept T1 V1");
  await next.wait("stale refusal",()=>next.screen().includes("请核对当前待验收版本"));
  assert.equal(show("T1").phase,"review");
  console.log("PASS rework changes V1 to V2, obsolete acceptance refused");
  await a.close(); await b.close(); await next.close();
  call("stop");
  assert.equal(JSON.parse(call("status")).online,false);
  call("resume");
  assert.ok(JSON.parse(call("status")).online);
  assert.equal(show("T1").session.id,t.session.id);
  console.log("PASS stop/resume keeps both tickets and the original Worker reference");
  const reopened=open("worker","T1");
  await reopened.wait("reopen or explicit refusal",()=>reopened.ended()||show("T1").presence==="online");
  const refused=reopened.ended();
  if(refused) {
    assert.match(reopened.screen(),/会话仍占用、状态未知或已变化/);
    assert.equal(show("T1").presence,"offline");
    console.log("LIMIT lease not free or unknown, reopen refused; positive resume not verified");
  } else {
    assert.equal(show("T1").session.id,t.session.id);
    assert.equal(show("T1").phase,"review");
    await reopened.wait("Worker");
    await reopened.close();
    console.log("PASS reopened the original Worker in an interactive terminal");
  }
  const finalRouter=open("router");
  await finalRouter.wait("Router");
  finalRouter.send("/osa accept T1 V2");
  await finalRouter.wait("accept V2",()=>show("T1").phase==="accepted");
  finalRouter.send("/osa accept T2 V1");
  await finalRouter.wait("accept V1",()=>show("T2").phase==="accepted");
  await finalRouter.close();
  console.log("PASS both versions accepted");
  call("stop");
  const channels=Bun.spawnSync([shell,"-NoProfile","-File",join(import.meta.dir,"channels.ps1"),"all","-Run",run],
    {cwd:repo,timeout:120000,stdin:"ignore"});
  assert.equal(channels.exitCode,0,String(channels.stderr));
  const personal=Bun.spawnSync([shell,"-NoProfile","-File",join(import.meta.dir,"result.ps1"),"-Run",run,"-Save"],
    {cwd:repo,timeout:30000,stdin:"ignore"});
  assert.equal(personal.exitCode,0,String(personal.stderr));
  const report=String(personal.stdout);
  const beforeNotes=report.split("## 我的判断")[0];
  assert.ok(beforeNotes.includes("[x]"),report);
  assert.ok(beforeNotes.includes("可选渠道只有一条"),report);
  assert.equal(beforeNotes.split("[ ]").length-1,refused?1:0,report);
  console.log(beforeNotes.split("\n").filter(line=>line.startsWith("- [")).join("\n"));
  const saved=JSON.parse(call("status")).home;
  const files=(await import("node:fs")).readdirSync(saved).filter(s=>/^acceptance-.*\.md$/.test(s));
  assert.equal(files.length,1);
  assert.ok(readFileSync(join(saved,files[0]),"utf8").includes("我的判断"));
  console.log("PASS personal acceptance record generated");
} finally {
  for(const {tty} of terminals) if(tty.pid()) tty.kill();
  await Promise.allSettled(terminals.map(t=>t.exit));
  call("stop");
}
