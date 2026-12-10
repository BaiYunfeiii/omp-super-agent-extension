import {startDispatcher,shouldWakeDispatcher} from "./start-dispatcher.mjs";
import {mainRouterId} from "./main-router.mjs";
import {routerOwner} from "./routers.mjs";
import {ensureTerminal} from "./terminal-client.mjs";
import {failedStart,pendingRouters,recoverQueue,retryRequest} from "./router-queue.mjs";

export async function recoverWorkers(store,runtime=process.execPath,wake=startDispatcher) {
  const pending=store.run("dispatch.jobs").filter(ticket=>shouldWakeDispatcher("run",ticket));
  const ids=store.db.query("SELECT request_id FROM web_requests WHERE status='dispatched' AND error IS NOT NULL")
    .all().map(row=>row.request_id);
  let ready=true;
  try {if(pending.length) await wake(runtime,store.home);}
  catch {ready=false;}
  for(const requestId of ids) store.run("web.wake",{requestId,ready});
}

// Both CLI and Web can initiate a wake. SQLite's Router reservation chooses
// one launcher. The session itself drains its queue even after Web exits.
export async function wakeRouter(store,id,entry,signal=new AbortController().signal) {
  // A CLI adapter can be the only caller after a crash or an idle shutdown.
  recoverQueue(store);
  const deadline=Date.now()+30000;
  while(!signal.aborted && routerOwner(store,id)?.state==="stopping" && Date.now()<deadline)
    await new Promise(resolve=>setTimeout(resolve,100));
  if(signal.aborted || !pendingRouters(store).includes(id)) return;
  if(routerOwner(store,id)) return;
  try {await ensureTerminal(store,id,entry,signal);}
  catch(error) {
    if(!signal.aborted) failedStart(store,id);
    throw error;
  }
}
export function createGatewayDispatch({store,entry,runtime=process.execPath,wake=startDispatcher,pollMs=500}) {
  const controller=new AbortController(),signal=controller.signal,starting=new Map();
  let timer,recovery,nextWake=0;
  const get=requestId=>store.run("web.get",{requestId});
  function tick() {
    if(signal.aborted) return;
    try {
      recoverQueue(store);
      if(!recovery && Date.now()>=nextWake) {
        nextWake=Date.now()+15000;
        if(store.db.query("SELECT 1 FROM web_requests WHERE status='dispatched' AND error IS NOT NULL LIMIT 1").get())
          recover();
      }
      for(const id of pendingRouters(store)) {
        if(starting.has(id) || routerOwner(store,id)) continue;
        const promise=wakeRouter(store,id,entry,signal).catch(()=>{
          if(!signal.aborted) console.error(id+" 暂时无法启动，请查看工作台请求记录");
        }).finally(()=>starting.delete(id));
        starting.set(id,promise);
      }
    } catch {console.error("无法检查 Router 队列，将重试");}
  }
  function recover() {
    recovery=recoverWorkers(store,runtime,wake).catch(()=>console.error("请核对待执行工单"))
      .finally(()=>{recovery=undefined;});
  }
  function start() {
    if(timer || signal.aborted) return;
    mainRouterId(store);
    recover();
    timer=setInterval(tick,pollMs);
    tick();
  }
  return {
    get,start,tick,list:()=>store.run("web.list"),
    submit(input) {
      if(signal.aborted) throw Error("本机工作台已关闭");
      const receipt=store.run("web.submit",input);
      start();tick();
      return receipt;
    },
    retry(id) {
      const receipt=retryRequest(store,id);
      tick();
      return receipt;
    },
    async close() {
      clearInterval(timer);
      controller.abort();
      await Promise.all([recovery,...starting.values()]);
    },
  };
}
export const createWebDispatch=createGatewayDispatch;
