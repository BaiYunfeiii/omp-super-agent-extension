import {randomUUID} from "node:crypto";
import {alive,now,requireThat as must,text} from "./common.mjs";
import {mainRouterId} from "./main-router.mjs";
import {routerOwner,routerSession} from "./routers.mjs";
import {ownerPresence} from "./store.mjs";
import {validateExternal,finishExternal,failExternal} from "./listener.mjs";

// Keep the original receipt ID. Distinct internal states prevent a still-running
// older quick dispatcher from claiming a request intended for a managed session.
export function initQueue(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS router_requests(
    request_id TEXT PRIMARY KEY,routerId TEXT NOT NULL,kind TEXT NOT NULL,source TEXT,
    receiptId TEXT UNIQUE,runId TEXT,reply TEXT);
    CREATE INDEX IF NOT EXISTS router_destination ON router_requests(routerId);
    CREATE TABLE IF NOT EXISTS router_activity(runId TEXT PRIMARY KEY,active INTEGER NOT NULL);`);
}
const query=`SELECT w.request_id AS requestId,w.project,w.request,w.status,w.token,
  q.routerId,q.kind,q.source,q.receiptId,q.runId FROM web_requests w JOIN router_requests q USING(request_id)`;
export function assign(store,requestId,project,{routerId,kind="dispatch",source=null,receiptId=null}={}) {
  routerId ||= mainRouterId(store);
  const r=routerSession(store,routerId);
  must(!r.project || r.project===project,"Router 不管理该项目");
  store.db.query("INSERT INTO router_requests(request_id,routerId,kind,source,receiptId) VALUES(?,?,?,?,?)")
    .run(requestId,routerId,kind,source,receiptId);
  store.db.query("UPDATE web_requests SET status='pending_router' WHERE request_id=?").run(requestId);
  return {requestId,routerId};
}
export function enqueueExternal(store,input) {
  const requestId=randomUUID();
  store.db.query("INSERT INTO web_requests(request_id,project,request,status) VALUES(?,?,?,'pending_router')")
    .run(requestId,input.project,input.request);
  return assign(store,requestId,input.project,input);
}
function checked(store,id,a) {
  const o=routerOwner(store,id);
  must(o && o.token===a.token && o.pid===a.pid && o.launcher===a.launcher && o.sid===a.sid &&
    ownerPresence(o)==="online","Router 已失去本次占用");
  return o;
}
function end(store,job,status,error,ids=[],reply=null) {
  store.db.query(`UPDATE web_requests SET status=?,error=?,ids=?,token=NULL,launcher=NULL,lease_until=NULL
    WHERE request_id=?`).run(status,error,JSON.stringify(ids),job.requestId);
  store.db.query("UPDATE router_requests SET reply=? WHERE request_id=?").run(reply,job.requestId);
}
function reject(store,job,reason,status="failed") {
  end(store,job,status,reason);
  if(job.source) failExternal(store,job,reason);
}
export function cancelExternal(store,receiptId,reason) {
  const job=store.db.query(query+" WHERE q.receiptId=? AND w.status IN ('pending_router','active_router')").get(receiptId);
  if(job) reject(store,job,reason);
}
export function claimRequest(store,id,a) {
  const {db}=store;
  if(!db.query("SELECT 1 FROM router_requests JOIN web_requests USING(request_id) WHERE routerId=? AND status='pending_router'").get(id)) return null;
  return db.transaction(()=>{
    const o=checked(store,id,a);
    if(db.query(query+" WHERE q.routerId=? AND w.status='active_router'").get(id)) return null;
    const job=db.query(query+" WHERE q.routerId=? AND w.status='pending_router' ORDER BY w.rowid LIMIT 1").get(id);
    if(!job) return null;
    const r=routerSession(store,id);
    must(!r.project || r.project===job.project,"项目范围不匹配");
    if(job.source) {
      try {validateExternal(store,job);}
      catch {reject(store,job,"来源、权限或工单归属已变化，请核对");return null;}
    }
    job.token=randomUUID();
    job.runId=o.runId;
    job.status="routing";
    db.query("UPDATE router_requests SET runId=? WHERE request_id=?").run(o.runId,job.requestId);
    db.query("UPDATE web_requests SET status='active_router',token=?,launcher=? WHERE request_id=?")
      .run(job.token,o.launcher,job.requestId);
    db.query("INSERT OR REPLACE INTO quick_routers VALUES(?,?,?)").run(job.requestId,o.pid,now());
    db.query("UPDATE router_runs SET busy=1 WHERE runId=?").run(o.runId);
    touchRouter(store,o.runId);
    return job;
  }).immediate();
}
function current(store,id,a,claim) {
  const o=checked(store,id,a);
  return store.db.query(query+` WHERE w.request_id=? AND w.status='active_router' AND w.token=?
    AND q.routerId=? AND q.runId=?`).get(claim.requestId,claim.token,id,o.runId);
}
export function completeRequest(store,id,a,claim,{goals,reply}) {
  return store.db.transaction(()=>{
    const job=current(store,id,a,claim);
    must(job,"任务已撤销或领取已失效");
    let result;
    if(job.source) {
      if(job.kind!=="dispatch") reply=text(reply,"答复");
      result=finishExternal(store,job,{goals,reply});
      end(store,job,job.kind==="dispatch"?"dispatched":job.kind==="consult"?"answered":"clarify",
        null,result.ids,job.kind==="dispatch"?null:reply);
    } else {
      const {requestId,project,request,token}=job;
      const {ids}=store.run("delegate",{requestId,project,request,goals},
        {kind:"local",actor:"router",source:"model",web:{requestId,token,runId:job.runId}});
      result={ids,wake:true};
    }
    for(const ticket of result.ids)
      store.db.query("INSERT INTO router_tickets VALUES(?,?,?,?)").run(id,ticket,job.requestId,job.runId);
    // Commit the need to wake alongside the tickets. The Router can disappear
    // after commit but before the detached dispatcher starts.
    if(result.wake) store.db.query("UPDATE web_requests SET error=? WHERE request_id=?")
      .run("工单已入队，等待确认后台派工启动",job.requestId);
    store.db.query("UPDATE routers SET updated=? WHERE number=?").run(now(),Number(id.slice(1)));
    touchRouter(store,job.runId);
    return result;
  }).immediate();
}
export function failRequest(store,id,a,claim,reason) {
  return store.db.transaction(()=>{
    // A stale heartbeat must fence successful writes, but the same generation
    // can still surrender its exact claim without blocking the next request.
    const o=routerOwner(store,id);
    if(!o || o.token!==a.token || o.pid!==a.pid || o.sid!==a.sid || o.launcher!==a.launcher) return;
    const job=store.db.query(query+` WHERE w.request_id=? AND w.status='active_router' AND w.token=?
      AND q.routerId=? AND q.runId=?`).get(claim.requestId,claim.token,id,o.runId);
    if(job) reject(store,job,reason || "Router 未完成处理，请核对",ownerPresence(o)==="online"?"failed":"check");
  }).immediate();
}
export function retryRequest(store,requestId) {
  return store.db.transaction(()=>{
    const job=store.db.query(query+" WHERE w.request_id=?").get(requestId);
    must(job && !job.source && ["failed","check"].includes(job.status),"只能重试未提交的网页请求");
    must(!store.db.query("SELECT 1 FROM delegations WHERE request_id=?").get(requestId),"请求已有交付记录");
    end(store,job,"pending_router",null);
    store.db.query("DELETE FROM quick_routers WHERE request_id=?").run(requestId);
    return store.run("web.get",{requestId});
  }).immediate();
}
export function recoverQueue(store) {
  const {db}=store;
  if(!db.query("SELECT 1 FROM web_requests WHERE status IN ('queued','routing','active_router') LIMIT 1").get()) return;
  // An interrupted legacy RPC has no durable session. Fence it before allowing
  // an explicit retry. Do not disturb a live, unexpired legacy claim.
  db.transaction(()=>{
    for(const row of db.query("SELECT * FROM web_requests WHERE status IN ('queued','routing')").all()) {
      if(row.status==="routing" && row.lease_until>Date.now() && alive(row.launcher)!==false) continue;
      assign(store,row.request_id,row.project);
      if(row.status==="routing") end(store,{requestId:row.request_id},"check","旧派工中断，请核对后重试");
    }
    for(const job of db.query(query+" WHERE w.status='active_router'").all()) {
      const owner=routerOwner(store,job.routerId);
      if(!owner || owner.runId!==job.runId || owner.state==="unknown" ||
        alive(owner.launcher)===false || alive(owner.pid)===false)
        reject(store,job,"Router 已失联，未确认的请求请先核对","check");
    }
  }).immediate();
}
export function pendingRouters({db}) {
  return db.query("SELECT DISTINCT routerId FROM router_requests JOIN web_requests USING(request_id) WHERE status='pending_router'").all().map(r=>r.routerId);
}
export function failedStart(store,id) {
  store.db.transaction(()=>{
    if(routerOwner(store,id)) return;
    for(const job of store.db.query(query+" WHERE q.routerId=? AND w.status='pending_router'").all(id))
      reject(store,job,"无法启动 OMP Router，请核对本机配置和会话历史");
  }).immediate();
}
export function touchRouter({db},runId) {
  db.query("INSERT OR REPLACE INTO router_activity VALUES(?,?)").run(runId,Date.now());
}
// The terminal client refreshes activity while attached. Allow time for a
// Gateway restart and reconnect before releasing a quiet, unattended Router.
export function retireIdle(store,id,a) {
  const o=routerOwner(store,id);
  if(!o || o.token!==a.token || o.busy || o.state!=="online") return false;
  const {db}=store;
  const expired=()=>{
    const last=db.query("SELECT active FROM router_activity WHERE runId=?").get(o.runId)?.active;
    return Date.now()-Math.max(last??0,Date.parse(o.started))>=15*60_000;
  };
  if(!expired()) return false;
  return db.transaction(()=>{
    const current=checked(store,id,a);
    if(current.busy || !expired() || db.query(query+" WHERE q.routerId=? AND w.status IN ('pending_router','active_router')").get(id)) return false;
    db.query("UPDATE router_runs SET state='stopping' WHERE runId=?").run(o.runId);
    return true;
  }).immediate();
}
