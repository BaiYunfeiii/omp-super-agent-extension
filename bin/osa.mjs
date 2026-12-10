#!/usr/bin/env bun
import {spawn} from "node:child_process";
import {sessionLease} from "../src/session-lease.mjs";
import {mainRouterId} from "../src/main-router.mjs";
import {reserveRouter,exitRouter} from "../src/routers.mjs";
import {existsSync} from "node:fs";
import {join,resolve} from "node:path";
import {openStore} from "../src/store.mjs";
import {parse,help} from "../src/commands.mjs";
import {alive,requireThat as must,text} from "../src/common.mjs";
import {runDispatcher} from "../src/dispatcher.mjs";
import {notifyDesktop} from "../src/desktop.mjs";
import {shouldWakeDispatcher,startDispatcher} from "../src/start-dispatcher.mjs";
import {attachConsole,hasTerminal,startAutomaticWorker} from "../src/terminal-client.mjs";

const base=resolve(import.meta.dir,"..");
const entry=join(base,"bin","osa.mjs");
const bundled=join(base,".runtime","node_modules","@oh-my-pi","pi-coding-agent","dist","cli.js");
const script=process.env.OSA_OMP_CLI ? resolve(process.env.OSA_OMP_CLI) : bundled;
const command=existsSync(script) ? [process.execPath,script] : [process.platform==="win32" ? "omp.exe" : "omp"];
async function web(store,args) {
  let port=0, noOpen=false;
  for(let i=0;i<args.length;i++) {
    if(args[i]==="--no-open" && !noOpen) noOpen=true;
    else if(args[i]==="--port" && !port && /^[1-9]\d{0,4}$/.test(args[i+1]) && +args[i+1]<=65535) port=+args[++i];
    else throw Error("工作台支持 web [--no-open] [--port 端口]");
  }
  const {startWorkbench}=await import("../src/web-server.mjs");
  const app=await startWorkbench({store,command,entry,port,assets:join(base,"web-dist")});
  console.log(app.url);
  if(!noOpen) {
    const launcher=process.platform==="win32"?"explorer.exe":process.platform==="darwin"?"open":"xdg-open";
    const browser=spawn(launcher,[app.url],{windowsHide:true,stdio:"ignore"});
    browser.once("error",()=>console.error("请在浏览器中打开上方的工作台链接"));
    browser.unref();
  }
  await new Promise(resolve=>{
    const stop=()=>{
      process.off("SIGINT",stop);
      process.off("SIGTERM",stop);
      resolve();
    };
    process.once("SIGINT",stop);
    process.once("SIGTERM",stop);
  });
  await app.close();
}

const lease=id=>sessionLease(command,id);
async function launch(store,id,terminal,routerId) {
  const autoAction=terminal?.autoAction,background=!!autoAction;
  const expected=(id ? store.get(id).session?.id : terminal?.sid) ?? null;
  const actor={kind:"launcher",pid:process.pid,expected,lease:lease(expected),background,terminal,autoAction};
  let reservation;
  try {
    reservation=id ? store.run("reserve",{id},actor) : routerId ?
      reserveRouter(store,routerId,{...terminal,launcher:process.pid,lease:actor.lease}) : null;
  } catch(error) {
    if(background && (store.owner(id) || error.code==="OSA_WORKER_BUSY" ||
      /目录与 .* 重叠|已有两个后台 Worker|目录准备中或上次准备中断|准备期间工单已变化/.test(error.message))) {
      process.exitCode=/目录准备中或上次准备中断/.test(error.message)?76:75;
      return;
    }
    if(background) store.run("dispatch.fail",{id,action:autoAction,reason:error.message.slice(0,300)});
    throw error;
  }
  const [exe,...args]=command;
  if(routerId) args.push("--no-extensions","--no-skills","--no-rules","--no-context-files","--no-lsp");
  args.push("--extension",base);
  args.push("--tools",id?"read,task,osa_work":"osa_route");
  if(expected && !reservation.ticket?.handoff) args.push("--resume",expected);
  if(background) args.push("--no-title");
  const env={...process.env,PI_AUTO_QA:"0",OSA_HOME:store.home,OSA_ROLE:id?"worker":"router",
    OSA_TICKET:id||"",OSA_TOKEN:reservation?.token||"",OSA_LAUNCHER:String(process.pid),
    OSA_DISPATCH_RUNTIME:process.execPath,OSA_ENTRY:entry,...(process.env.OSA_OMP_CLI ? {OSA_OMP_CLI:script} : {})};
  env.OSA_HOSTED=terminal?"1":"0";
  env.OSA_BACKGROUND=background?"1":"0";
  env.OSA_ROUTER_ID=routerId||"";
  delete env.OSA_WEB_REQUEST_ID;
  delete env.OSA_WEB_REQUEST_TOKEN;
  let clean=false, child, startup;
  // Recover the observer independently of the Gateway. The replacement watches
  // this launcher until release, including time spent waiting in an open PTY.
  let dispatcher=terminal?.dispatcher,recovering;
  function recoverObserver() {
    if(!background || alive(dispatcher)!==false) return;
    return recovering??=startDispatcher(process.execPath,store.home,process.pid)
      .then(pid=>{dispatcher=pid;})
      .catch(()=>console.error("派工观察进程启动失败，将重试"))
      .finally(()=>{recovering=undefined;});
  }
  const watch=background?setInterval(recoverObserver,1500):undefined;
  try {
    child=spawn(exe,args,{cwd:routerId ? store.home : reservation?.ticket.dir || process.cwd(),env,
      stdio:"inherit",windowsHide:true});
    if(background) startup=setTimeout(()=>{
      // Only terminate this launcher's own unbound child. Fencing the exact
      // reservation first makes a simultaneous successful bind win safely.
      const fenced=store.db.query(`UPDATE owners SET state='stopping' WHERE id=? AND token=?
        AND launcher=? AND state='starting' AND pid IS NULL`).run(id,reservation.token,process.pid);
      if(fenced.changes && child.exitCode===null) child.kill();
    },40000);
    const code=await new Promise((ok,fail)=>{
      child.once("error",fail);
      child.once("close",code=>ok(code ?? 1));
    });
    clean=code===0;
    process.exitCode=code;
  } finally {
    clearTimeout(startup);
    clearInterval(watch);
    if(routerId && exitRouter(store,routerId,reservation.token,clean || !child?.pid)) {
      const {ensureTerminal}=await import("../src/terminal-client.mjs");
      await ensureTerminal(store,routerId,entry,new AbortController().signal,{previous:reservation.runId});
    }
    if(id) {
      const owner=store.owner(id);
      const exitedBeforeBind=background && owner && !owner.pid &&
        (child?.exitCode!=null || child?.signalCode!=null);
      const result=store.run("exit",{id,clean:clean || !child?.pid || exitedBeforeBind},{...actor,token:reservation.token});
      await recoverObserver();
      if(result.restartRequested) {
        const {ensureTerminal}=await import("../src/terminal-client.mjs");
        await ensureTerminal(store,id,entry,new AbortController().signal,{previous:reservation.token});
      } else if(shouldWakeDispatcher("run",result)) await startDispatcher(process.execPath,store.home);
    }
  }
}

async function main() {
  const [cmd,...args]=process.argv.slice(2);
  if(!cmd || ["help","--help","-h"].includes(cmd)) return console.log(help+"\nosa web   ·   osa router   ·   osa worker T1");
  const store=openStore();
  try {
    if(cmd==="web") return await web(store,args);
    if(cmd==="router") {
      must(args.length<=1 && (!args.length || args[0]==="--standalone" || /^R[1-9]\d*$/.test(args[0])),
        "请使用 osa router、osa router R1 或 osa router --standalone");
      if(store.run("dispatch.jobs").length) {
        try { await startDispatcher(process.execPath,store.home); }
        catch { console.error("后台派工启动失败，请运行 osa dispatch 重试"); }
      }
      if(args[0]==="--standalone") return await launch(store,null);
      return await attachConsole(store,args[0] || mainRouterId(store),entry);
    }
    if(cmd==="hosted-worker" || cmd==="hosted-router") {
      const {OSA_PIPE:pipe,OSA_SECRET:secret,OSA_HOST_SID:sid,OSA_PREVIOUS:previous,OSA_AUTO_ACTION:autoAction}=process.env;
      // Lease probes, Git and OMP all inherit the launcher environment.
      delete process.env.OSA_SECRET;
      delete process.env.OSA_PIPE;
      delete process.env.OSA_HOST_SID;
      delete process.env.OSA_PREVIOUS;
      delete process.env.OSA_AUTO_ACTION;
      const dispatcher=Number(process.env.OSA_AUTO_DISPATCHER);
      delete process.env.OSA_AUTO_DISPATCHER;
      must(pipe && secret && sid!==undefined,"缺少托管会话信息");
      const terminal={pipe,secret,sid:sid||null,previous};
      if(cmd==="hosted-router") return await launch(store,null,terminal,text(args[0],"Router ID"));
      return await launch(store,text(args[0],"工单 ID"),{...terminal,autoAction,dispatcher});
    }
    if(cmd==="worker") {
      const id=text(args[0],"工单 ID");
      if(hasTerminal(store,id)) return await attachConsole(store,id);
      return await launch(store,id);
    }
    if(cmd==="dispatch") {
      const watchLauncher=Number(process.env.OSA_WATCH_LAUNCHER);
      delete process.env.OSA_WATCH_LAUNCHER;
      await runDispatcher({
        store,watchLauncher,runWorker:ticket=>startAutomaticWorker(store,ticket,entry),
        notify:process.env.PI_NOTIFICATIONS==="off" ? undefined :
          (ticket,key)=>notifyDesktop({ticket,key,entry,home:store.home}),
      });
      return;
    }
    const [op,p]=args.length===1 && args[0]==="-" ? [cmd,await new Response(Bun.stdin.stream()).json()] :
      parse([cmd,...args].join(" "));
    must(op!=="delegate","请先打开专用 Router，在 OMP 内用 /osa run 项目名 调研请求");
    let actor;
    if(op==="release") {
      const o=store.owner(p.id);
      must(o,"没有待释放的占用");
      actor={kind:"reconciler",token:o.token,lease:lease(o.sid)};
    }
    const result=op==="listener.ingest"
      ? await (await import("../src/http-inbox.mjs")).listenerReceiver({store})(p)
      : store.run(op==="open"?"show":op==="new"?"create":op,p,actor);
    if(op==="listener.ingest" && result.status==="queued" && result.routerId) {
      const {wakeRouter}=await import("../src/web-dispatch.mjs");
      try {await wakeRouter(store,result.routerId,entry);}
      catch {console.error("请求已收件，Router 启动未确认，请核对原回执");}
    }
    if(op==="listener.ingest" && result.duplicate && result.requestId &&
      store.run("web.get",{requestId:result.requestId})?.error && result.status==="created") {
      const {recoverWorkers}=await import("../src/web-dispatch.mjs");
      await recoverWorkers(store);
    }
    if(shouldWakeDispatcher(op,result)) {
      try { await startDispatcher(process.execPath,store.home); }
      catch { console.error("后台派工启动失败，请运行 osa dispatch 重试"); }
    }
    console.log(JSON.stringify(result,null,2));
  } finally {store.close();}
}
try {await main();} catch(e) {console.error(JSON.stringify({error:e.message}));process.exitCode=1;}
