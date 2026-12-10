import {createHash,timingSafeEqual} from "node:crypto";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {shouldWakeDispatcher,startDispatcher} from "./start-dispatcher.mjs";

// Only token digests live in OSA_HOME. Re-read on every request so revocation
// does not require restarting a Gateway with active browser connections.
function sourceFor(file,authorization) {
  const keys=JSON.parse(readFileSync(file,"utf8").replace(/^\uFEFF/,""));
  if(!Array.isArray(keys)) throw Error("invalid key list");
  const token=/^Bearer ([A-Za-z0-9._~-]{32,256})$/i.exec(authorization ?? "")?.[1];
  const digest=createHash("sha256").update(token ?? "").digest();
  const seen=new Set();
  let source;
  for(const key of keys) {
    if(typeof key?.source!=="string" || !key.source || key.source.trim()!==key.source ||
      typeof key.sha256!=="string" || !/^[a-f0-9]{64}$/.test(key.sha256) || seen.has(key.sha256))
      throw Error("invalid key");
    seen.add(key.sha256);
    if(token && timingSafeEqual(digest,Buffer.from(key.sha256,"hex"))) source=key.source;
  }
  return source;
}

// The receipt, ticket mutation and permission to wake this particular queued
// action commit together. A later action cannot inherit a previous wake.
function receive(store,event) {
  const receipt=store.run("listener.ingest",event);
  if(!receipt.id || !["created","answered","forwarded","clue"].includes(receipt.status)) return {receipt};
  if(receipt.wakeCandidate) {
    store.db.query(`UPDATE actions SET detail=json_set(detail,'$.listenerWake',?)
      WHERE id=? AND state='queued'`).run(receipt.receiptId,receipt.id);
  }
  const ticket=store.run("show",{id:receipt.id});
  if(!shouldWakeDispatcher("run",ticket) || ticket.phase!=="working") return {receipt};
  const job=ticket.pending.find(row=>row.state==="queued");
  if(receipt.duplicate && job.detail.httpRetry!==receipt.receiptId) return {receipt};
  store.db.query("UPDATE actions SET detail=json_set(detail,'$.httpRetry',?) WHERE action=?")
    .run(receipt.receiptId,job.action);
  return {receipt,action:job.action};
}

// Both the trusted CLI and the authenticated HTTP adapter use the same
// post-commit wake logic. Router activation belongs to their respective hosts.
export function listenerReceiver({store,wake=startDispatcher}) {
  const ingest=store.db.transaction(event=>receive(store,event)).immediate;
  const waking=new Map();
  return async event=>{
    const {receipt,action}=ingest(event);
    if(!action) return receipt;
    try {
      if(!waking.has(action)) waking.set(action,Promise.resolve().then(()=>wake(process.execPath,store.home))
        .finally(()=>waking.delete(action)));
      await waking.get(action);
      store.db.query(`UPDATE actions SET detail=json_remove(detail,'$.httpRetry')
        WHERE action=? AND json_extract(detail,'$.httpRetry')=?`).run(action,receipt.receiptId);
      return receipt;
    } catch {
      return {...receipt,warning:"收件已提交，未确认派工启动。请用原事件编号重试或运行 osa dispatch"};
    }
  };
}

export function httpInbox({store,wake=startDispatcher}) {
  const file=join(store.home,"http-inbox.json");
  const ingest=listenerReceiver({store,wake});
  return async c=>{
    c.header("Cache-Control","no-store");
    c.header("X-Content-Type-Options","nosniff");
    const fail=(error,status)=>c.json({error},status);
    if(c.req.header("Origin")!==undefined) return fail("仅接受本机适配器投递",403);
    // Read the bounded body before checking the current key list. A slow upload
    // must not retain a credential revoked while waiting for the last byte.
    let body;
    try {body=await c.req.text();} catch {return fail("请求未完整接收",400);}
    let source;
    try {source=sourceFor(file,c.req.header("Authorization"));}
    catch(error) {
      return error.code==="ENOENT" ? fail("收件未启用",404) : fail("收件凭据配置不可用",503);
    }
    if(!source) return fail("收件凭据无效",401);
    if(c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase()!=="application/json")
      return fail("请提交 JSON",415);
    let event;
    try {event=JSON.parse(body);} catch {return fail("无效 JSON",400);}
    if(!event || event.source!==source) return fail("来源与凭据不匹配",403);
    let receipt;
    try {receipt=await ingest(event);}
    catch(error) {
      if(error.code==="OSA_EVENT_CONFLICT") return fail(error.message,409);
      if(error.code?.startsWith("SQLITE_")) return fail("收件暂不可用，请用原事件编号重试",503);
      return fail("收件失败，请核对连接、空间和事件字段",400);
    }
    // Local reconciliation notes may quote private Router guidance. Retries
    // expose the disposition, never the operator's private explanation.
    const {note,...publicReceipt}=receipt;
    if(receipt.status==="unauthorized") return c.json(publicReceipt,403);
    return c.json(publicReceipt,receipt.warning?503:200);
  };
}
