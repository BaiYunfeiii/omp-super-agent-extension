import {spawn} from "node:child_process";
import {dirname} from "node:path";
import {createInterface} from "node:readline";
import {startDispatcher,shouldWakeDispatcher} from "./start-dispatcher.mjs";

function runRouter({command,entry,runtime,home,claim,signal,timeoutMs}) {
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

export function createWebDispatch({store,command,entry,runtime=process.execPath,
  wake=startDispatcher,pollMs=500,timeoutMs=90_000}) {
  const controller=new AbortController(), signal=controller.signal;
  let timer, running;
  let recover=true;
  const get=requestId=>store.run("web.get",{requestId});
  async function wakeWorkers(requestIds) {
    try {
      await wake(runtime,store.home);
      for(const requestId of requestIds) store.run("web.wake",{requestId,ready:true});
    } catch {
      for(const requestId of requestIds) store.run("web.wake",{requestId,ready:false});
    }
  }
  async function step() {
    if(recover) {
      recover=false;
      const pending=store.run("dispatch.jobs").filter(ticket=>shouldWakeDispatcher("run",ticket));
      if(pending.length) {
        const webIds=new Set(store.run("web.list").map(receipt=>receipt.requestId));
        const requestIds=new Set(pending.map(ticket=>ticket.delegation?.requestId).filter(id=>webIds.has(id)));
        await wakeWorkers(requestIds);
      }
    }
    if(signal.aborted) return;
    const claim=store.run("web.claim");
    if(!claim) return;
    const {receipt:{requestId},token}=claim;
    let outcome;
    try {
      outcome=await runRouter({command,entry,runtime,home:store.home,claim,signal,timeoutMs});
    } catch {
      outcome="start";
    }
    const result=get(requestId);
    if(result?.status==="dispatched") await wakeWorkers([requestId]);
    else if(signal.aborted || outcome==="closed") store.run("web.release",{requestId,token});
    else store.run("web.fail",{requestId,token,error:outcome});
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
