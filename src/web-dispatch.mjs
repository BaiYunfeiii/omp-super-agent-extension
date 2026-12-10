import {spawn} from "node:child_process";
import {dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {alive,now} from "./common.mjs";
import {createInterface} from "node:readline";
import {startDispatcher,shouldWakeDispatcher} from "./start-dispatcher.mjs";

function runRouter({command,entry,runtime,home,claim,signal,timeoutMs,onSpawn}) {
  return new Promise(resolve=>{
    const [file,...args]=command;
    // Send only a fixed local command over RPC. The extension obtains original
    // request text by validating the private claim against the shared store.
    const child=spawn(file,[...args,"--mode","rpc","--no-session","--no-title",
      "--no-extensions","--no-skills","--no-rules","--no-context-files","--no-lsp",
      "--extension",dirname(dirname(entry)),"--tools","osa_route"],{
      cwd:home,windowsHide:true,stdio:["pipe","pipe","ignore"],
      env:{...process.env,OSA_HOME:home,OSA_ROLE:"router",OSA_ENTRY:entry,OSA_DISPATCH_RUNTIME:runtime,
        OSA_TICKET:"",OSA_TOKEN:"",OSA_LAUNCHER:"",PI_AUTO_QA:"0",
        OSA_WEB_REQUEST_ID:claim.receipt.requestId,OSA_WEB_REQUEST_TOKEN:claim.token},
    });
    const lines=createInterface({input:child.stdout});
    let sent=false, invoked=false, stopping=false, outcome="start", killTimer;
    const timeout=setTimeout(()=>stop(sent?"timeout":"start"),timeoutMs);
    const abort=()=>stop("closed");
    function stop(reason) {
      if(stopping) return;
      stopping=true;
      outcome=reason;
      child.stdin.end();
      killTimer=setTimeout(()=>child.kill(),2000);
    }
    signal.addEventListener("abort",abort,{once:true});
    if(signal.aborted) abort();
    lines.on("line",line=>{
      if(stopping || line.length>4000) return;
      let event;
      try {event=JSON.parse(line);} catch {return;}
      if(event.type==="ready" && !sent) {
        sent=true;
        child.stdin.write(JSON.stringify({id:"web-dispatch",type:"prompt",message:"/osa __web_dispatch"})+"\n");
      } else if(event.type==="response" && event.id==="web-dispatch" && event.success===false) stop("noPlan");
      else if(event.type==="agent_start") invoked=true;
      else if(event.type==="session_settled" && invoked) stop("noPlan");
      else if(event.type==="extension_error") stop("start");
    });
    child.stdin.on("error",()=>stop("start"));
    child.once("spawn",()=>{
      try {onSpawn?.(claim,child.pid);}
      catch {stop("start");}
    });
    child.once("error",()=>stop("start"));
    child.once("close",()=>{
      clearTimeout(timeout);
      clearTimeout(killTimer);
      signal.removeEventListener("abort",abort);
      lines.close();
      resolve(outcome);
    });
  });
}

async function wakeWorkers({store,runtime=process.execPath,wake=startDispatcher},requestIds) {
  let ready=true;
  try {await wake(runtime,store.home);}
  catch {ready=false;}
  for(const requestId of requestIds) store.run("web.wake",{requestId,ready});
}

async function recoverWorkers(options) {
  const {store}=options;
  const pending=store.run("dispatch.jobs").filter(ticket=>shouldWakeDispatcher("run",ticket));
  if(!pending.length) return;
  const webIds=new Set(store.run("web.list").map(receipt=>receipt.requestId));
  const ids=new Set(pending.map(ticket=>ticket.delegation?.requestId).filter(id=>webIds.has(id)));
  await wakeWorkers(options,ids);
}

async function routeOne(options,signal) {
  const {store,command,entry,runtime=process.execPath,timeoutMs=90_000,onSpawn}=options;
  const claim=store.run("web.claim");
  if(!claim) return false;
  const {receipt:{requestId},token}=claim;
  let outcome;
  try {
    outcome=await runRouter({command,entry,runtime,home:store.home,claim,signal,timeoutMs,onSpawn});
  } catch {
    outcome="start";
  }
  const result=store.run("web.get",{requestId});
  if(result?.status==="dispatched") await wakeWorkers(options,[requestId]);
  else if(signal.aborted || outcome==="closed") store.run("web.release",{requestId,token});
  else store.run("web.fail",{requestId,token,error:outcome});
  return true;
}

// The detached process claims its own requests. A Gateway never owns a lease
// that needs transferring across a crash, and the RPC itself remains private.
export async function drainWebQueue(options) {
  const {store}=options;
  const signal=new AbortController().signal;
  const record=store.db.query(`INSERT OR REPLACE INTO quick_routers(request_id,pid,started)
    SELECT request_id,?,? FROM web_requests WHERE request_id=? AND token=? AND status='routing'`);
  const onSpawn=({receipt,token},pid)=>record.run(pid,now(),receipt.requestId,token);
  while(await routeOne({...options,onSpawn},signal)) { /* drain requests submitted while routing */ }
}

function gatewayHost({store,command,entry,runtime=process.execPath}) {
  const active=store.db.query("SELECT launcher,lease_until FROM web_requests WHERE status='routing' LIMIT 1");
  const queued=store.db.query("SELECT 1 FROM web_requests WHERE status='queued' LIMIT 1");
  const script=fileURLToPath(new URL("./quick-router.mjs",import.meta.url));
  let child;
  return {
    tick() {
      const current=active.get();
      if(current) {
        if(current.lease_until>Date.now() && alive(current.launcher)!==false) return;
        // An expired owner must not block recovery just because this Gateway
        // still holds its process handle. The new claim invalidates its token.
        if(child && child.pid!==current.launcher) return;
      } else if(child || !queued.get()) return;
      const env={...process.env,OSA_HOME:store.home};
      if(env.OSA_OMP_CLI) env.OSA_OMP_CLI=resolve(env.OSA_OMP_CLI);
      const next=spawn(runtime,[script,entry,...command],{detached:true,windowsHide:true,stdio:"ignore",env});
      child=next;
      next.once("error",()=>console.error("无法启动快速派工进程，未领取的请求仍在队列中"));
      next.once("close",()=>{if(child===next) child=undefined;});
      next.unref();
    },
  };
}

export function createGatewayDispatch(options) {
  return createWebDispatch(options,gatewayHost(options));
}

export function createWebDispatch(options,host) {
  const {store,pollMs=500}=options;
  const controller=new AbortController(), signal=controller.signal;
  let timer, running;
  let recover=true;
  const get=requestId=>store.run("web.get",{requestId});
  async function step() {
    if(recover) {
      await recoverWorkers(options);
      recover=false;
    }
    if(signal.aborted) return;
    if(host) host.tick();
    else await routeOne(options,signal);
  }
  function tick() {
    if(!running && !signal.aborted) {
      running=Promise.resolve().then(step)
        .catch(()=>console.error("网页派工暂不可用，未完成的委托仍保存在本机。"))
        .finally(()=>{running=undefined;});
    }
  }
  function start() {
    if(!timer && !signal.aborted) {
      timer=setInterval(tick,pollMs);
      tick();
    }
  }
  return {
    submit(request) {
      if(signal.aborted) throw Error("本机工作台已关闭");
      const receipt=store.run("web.submit",request);
      start();
      tick();
      return receipt;
    },
    get,
    list:()=>store.run("web.list"),
    start,
    async close() {
      clearInterval(timer);
      controller.abort();
      await running;
    },
  };
}
