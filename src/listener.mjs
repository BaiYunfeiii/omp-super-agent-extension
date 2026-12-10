// Trusted local adapters verify platform identities before submitting events. All
// operations run in the caller's transaction. Network I/O belongs in the adapter.
import {createHash,randomUUID} from "node:crypto";
import {now,requireThat as must,text} from "./common.mjs";
import {resolvePolicy} from "./policy.mjs";
import {asksToWait} from "./workflow.mjs";

export function initListener(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS channels(source TEXT PRIMARY KEY, config TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS threads(source TEXT, space TEXT, thread TEXT, id TEXT,
      origin INTEGER, reply INTEGER, PRIMARY KEY(source,space,thread,id));
    CREATE UNIQUE INDEX IF NOT EXISTS one_origin ON threads(id) WHERE origin=1;
    CREATE TABLE IF NOT EXISTS inbound(receipt TEXT PRIMARY KEY, source TEXT, space TEXT, event TEXT,
      payload TEXT, result TEXT, created TEXT, UNIQUE(source,space,event));
    CREATE TABLE IF NOT EXISTS outbound(op TEXT PRIMARY KEY, source TEXT, id TEXT, message TEXT,
      status TEXT, claim TEXT, expires INTEGER, created TEXT, receipt TEXT);
    CREATE INDEX IF NOT EXISTS by_channel ON outbound(source,status);
    CREATE TABLE IF NOT EXISTS settlements(op TEXT, claim TEXT, result TEXT, PRIMARY KEY(op,claim));
  `);
}

const pref = () => process.env.OSA_USER || "default";
const key = (value,label) => text(value,label,256);
const bool = (value,fallback=false) => {
  if(value===undefined) return fallback;
  must(typeof value==="boolean","需要布尔值");
  return value;
};
const canonical = value => JSON.stringify(value, (_,v) =>
  v && typeof v==="object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
function fields(o,names) {
  must(o && typeof o==="object" && !Array.isArray(o),"需要 JSON 对象");
  for(const k of Object.keys(o)) must(names.includes(k),"不支持字段 "+k);
}
function ids(list,label) {
  must(Array.isArray(list) && list.length,label+" 至少一项");
  return [...new Set(list.map(v=>key(v,label)))];
}
function channel(db,source) {
  const row=db.query("SELECT config FROM channels WHERE source=?").get(key(source,"source"));
  must(row,"尚未登记此连接");
  const c=JSON.parse(row.config);
  must(c.user===pref(),"连接属于其他偏好用户");
  return c;
}
function register(api,p) {
  const {db}=api;
  fields(p,["source","project","spaces","actors","send","enabled","collectOnly","autoRules"]);
  const source=key(p.source,"source"),project=key(p.project,"project");
  must(db.query("SELECT 1 FROM projects WHERE name=?").get(project),"请先登记项目");
  const old=db.query("SELECT 1 FROM channels WHERE source=?").get(source) && channel(db,source);
  if(old) must(old.project===project,"连接不能换绑项目，请另用实例名");
  must(Array.isArray(p.autoRules ?? []),"autoRules 应为数组");
  const autoRules=(p.autoRules ?? []).map(r=>{
    fields(r,["type","contains","actor","actorKind"]);
    const rule={type:key(r.type,"规则事件类型")};
    if(r.contains!==undefined) rule.contains=key(r.contains,"规则关键词");
    if(r.actor!==undefined || r.actorKind!==undefined) {
      must(["bot","system"].includes(r.actorKind),"自动来源需指定 bot 或 system");
      rule.actor=key(r.actor,"规则账号");
      rule.actorKind=r.actorKind;
    }
    return rule;
  });
  const c={source,project,user:pref(),spaces:ids(p.spaces,"spaces"),actors:ids(p.actors,"actors"),
    send:bool(p.send),enabled:bool(p.enabled,true),collectOnly:bool(p.collectOnly),autoRules};
  db.query("INSERT OR REPLACE INTO channels VALUES (?,?)").run(source,JSON.stringify(c));
  // Removing a destination revokes its old grant. Re-enabling the adapter must
  // not silently reactivate previously queued posts.
  const removedActor=old?.actors.some(id=>!c.actors.includes(id));
  if(old && api.suspendSource) {
    const removedRule=old.autoRules.some(r=>!c.autoRules.some(next=>canonical(r)===canonical(next)));
    for(const row of db.query("SELECT DISTINCT id,space FROM threads WHERE source=?").all(source)) {
      if(removedActor || removedRule || !c.enabled || c.collectOnly || !c.spaces.includes(row.space))
        api.suspendSource(row.id,source);
    }
  }
  for(const row of db.query("SELECT id,space FROM threads WHERE source=? AND origin=1").all(source))
    if(removedActor || !canSend(c,row.space)) db.query("UPDATE threads SET reply=0 WHERE id=?").run(row.id);
  refresh(api,source);
  return c;
}

const canSend=(c,space)=>c.enabled && !c.collectOnly && c.send && c.spaces.includes(space);
function address(c,p) {
  const space=key(p.space,"space"),thread=key(p.thread,"thread");
  must(c.enabled && c.spaces.includes(space),"连接停用或空间未获准");
  return {source:c.source,space,thread};
}
function related(db,to) {
  return db.query("SELECT id FROM threads WHERE source=? AND space=? AND thread=? ORDER BY id")
    .all(to.source,to.space,to.thread).map(r=>r.id);
}
const originOf=(db,id)=>db.query("SELECT * FROM threads WHERE id=? AND origin=1").get(id);
function bind(api,c,to,id,origin=false) {
  const {db}=api,t=api.get(id);
  must(t.project===c.project && (t.user ?? "default")===c.user,"不能跨项目或偏好用户绑定");
  const old=originOf(db,id);
  must(!origin || !old || (old.source===to.source && old.space===to.space && old.thread===to.thread),
    "工单已有原话题");
  const grant=origin && canSend(c,to.space) && api.effective(t).reply==="origin";
  db.query(`INSERT INTO threads VALUES (?,?,?,?,?,?) ON CONFLICT(source,space,thread,id)
    DO UPDATE SET origin=1,reply=excluded.reply WHERE threads.origin=0 AND excluded.origin=1`)
    .run(to.source,to.space,to.thread,id,+origin,+grant);
  const bound=db.query("SELECT origin,reply FROM threads WHERE source=? AND space=? AND thread=? AND id=?")
    .get(to.source,to.space,to.thread,id);
  return {id,to,origin:!!bound.origin,reply:!!bound.reply};
}

const directed=e=>["answer","restrict","pause","clue"].includes(e.kind) || e.restrict===true;

function normalize(c,p) {
  fields(p,["version","source","space","thread","eventId","actor","kind","text","type","data","question","id","restrict","clarify","hold","block"]);
  must(p.version===1,"仅支持 version 1");
  const to=address(c,p);
  fields(p.actor,["id","kind"]);
  must(["person","bot","system"].includes(p.actor.kind),"未知操作者类别");
  must(["request","feedback","answer","restrict","event","pause","clue"].includes(p.kind),"未知事件 kind");
  const e={...p,...to,eventId:key(p.eventId,"eventId"),actor:{id:key(p.actor.id,"actor.id"),kind:p.actor.kind}};
  if(p.kind==="event") e.type=key(p.type,"type");
  if(p.text!==undefined || ["request","feedback","answer","clue"].includes(p.kind)) text(p.text,"text");
  if(p.kind==="answer") e.question=key(p.question,"question");
  if(p.kind==="clue") e.block=key(p.block,"block");
  else must(p.block===undefined,"只有 clue 可以指定 block");
  if(p.hold!==undefined) {
    must(p.kind==="answer","只有 answer 可以指定 hold，单独暂停请用 pause");
    bool(p.hold);
  }
  if(p.id!==undefined) e.id=key(p.id,"id");
  bool(p.restrict);
  bool(p.clarify);
  must(!p.restrict || p.kind!=="event","普通平台事件不接受授权指令，请单独发送 restrict");
  must(canonical(e).length<=65536,"单个事件过大");
  return e;
}

function createFrom(api,c,e,goal,origin,waitReason) {
  const t=api.create({project:c.project,goal,mandate:"只读调查。修改、发布或扩大范围需本机明确授权。"});
  bind(api,c,address(c,e),t.id,origin);
  api.log(t.id,"listener.created",{source:c.source,space:e.space,thread:e.thread,event:e.eventId,actor:e.actor});
  if(t.hold) return {status:"paused",id:t.id,hold:t.hold.id};
  if(waitReason) {
    const held=api.run("pause",{id:t.id,text:waitReason},{kind:"local",actor:"operator",source:"resolve"});
    return {status:"paused",id:t.id,hold:held.hold.id};
  }
  api.queueRequest?.(t.id,c.source,e.eventId);
  return {status:"created",id:t.id};
}
function deliver(api,e,id,operator,textOverride) {
  const actor={kind:"external",actor:operator ?? e.actor.id,source:e.source,event:e.eventId};
  const t=api.get(id);
  const restrict=e.kind==="restrict" || e.restrict===true;
  if(restrict) api.run("restrict",{id},actor);
  if(!e.hold && !["accepted","stopped"].includes(t.phase) && asksToWait(e.text)) {
    const op=["feedback","request","clue"].includes(e.kind)?"feedback":"pause";
    const paused=api.run(op,{id,text:e.text},actor);
    return {status:"paused",id,hold:paused.hold.id,restricted:restrict};
  }
  if(e.kind==="restrict") return {status:"restricted",id};
  if(e.kind==="answer" && !e.hold) {
    if(t.question?.id!==e.question) return {status:"stale",id,restricted:restrict};
    if(t.hold) return {status:"blocked",id,restricted:restrict,reason:"人工等待只能由本机明确解除"};
  }
  // Preserve a valid restriction even if the accompanying choice cannot be applied.
  // Roll back just the attempted delivery and expose it for local reconciliation.
  const answer=e.kind==="answer";
  try {
    return api.db.transaction(()=>{
      if(e.kind==="pause") {
        const paused=api.run("pause",{id,text:e.text ?? "外部操作者要求暂停"},actor);
        return {status:"paused",id,hold:paused.hold.id,restricted:restrict};
      }
      if(e.kind==="clue") {
        api.run("clue",{id,block:e.block,text:e.text},actor);
        return {status:"clue",id,restricted:restrict};
      }
      if(answer && e.hold) {
        // Even if the choice has expired, the independent hold still applies.
        const held=api.run("hold-answer",{id,question:e.question,text:e.text},actor);
        return {status:held.hold.outcome==="recorded"?"held":"stale",id,hold:held.hold.id,restricted:restrict};
      }
      api.run(answer?"answer":"feedback",
        {id,...(answer?{question:e.question}:{}),text:textOverride ?? e.text},actor);
      return {status:answer?"answered":"forwarded",id,restricted:restrict};
    })();
  } catch(error) {
    return {status:"blocked",id,restricted:restrict,reason:String(error.message).slice(0,400)};
  }
}
function route(api,c,e) {
  const candidates=related(api.db,e);
  const allowed=e.actor.kind==="person" && c.actors.includes(e.actor.id);
  if(c.collectOnly) return {status:"collected"};
  if(e.kind==="event") {
    if(candidates.length) {
      for(const id of candidates) api.log(id,"listener.context",{source:e.source,space:e.space,event:e.eventId,type:e.type});
      return {status:"context",candidates};
    }
    const mode=resolvePolicy(api.db,c).values.proactive;
    if(mode==="off") return {status:"ignored",mode};
    const rule=c.autoRules.find(r=>r.type===e.type && (!r.contains || e.text?.includes(r.contains)) &&
      (r.actor ? r.actor===e.actor.id && r.actorKind===e.actor.kind : allowed));
    if(!rule) return {status:"ignored",mode};
    if(mode==="observe") return {status:"observed",wouldAccept:true,rule};
    return {...createFrom(api,c,e,e.text || e.type,true),mode,rule};
  }
  if(!allowed) return {status:"unauthorized"};
  if(e.id && !candidates.includes(e.id)) return {status:"clarify",candidates};
  if(e.clarify || (!e.id && candidates.length>1)) return {status:"clarify",candidates};
  const id=e.id ?? candidates[0];
  if(id) return deliver(api,e,id);
  if(e.kind==="request" && !e.restrict && !asksToWait(e.text)) return createFrom(api,c,e,e.text,true);
  return {status:"clarify",candidates};
}

function ingest(api,p) {
  const {db}=api,c=channel(db,p.source),e=normalize(c,p),payload=canonical(e);
  const old=db.query("SELECT * FROM inbound WHERE source=? AND space=? AND event=?")
    .get(c.source,e.space,e.eventId);
  if(old) {
    if(old.payload!==payload) throw Object.assign(Error("相同事件 ID 内容冲突，请核对来源"),
      {code:"OSA_EVENT_CONFLICT"});
    const {wakeCandidate,...prior}=JSON.parse(old.result);
    return {...prior,receiptId:old.receipt,duplicate:true};
  }
  const receiptId=randomUUID(),result=route(api,c,e);
  if(["created","answered"].includes(result.status) && !e.restrict && e.kind!=="event") {
    const ticket=api.get(result.id);
    if(!ticket.hold && !ticket.block && api.effective(ticket).wake==="explicit")
      result.wakeCandidate=result.id;
  }
  db.query("INSERT INTO inbound VALUES (?,?,?,?,?,?,?)")
    .run(receiptId,c.source,e.space,e.eventId,payload,JSON.stringify(result),now());
  return {...result,receiptId,duplicate:false};
}
function resolveEvent(api,p) {
  const {db}=api;
  const row=db.query("SELECT * FROM inbound WHERE receipt=?").get(key(p.receiptId,"receiptId"));
  must(row,"找不到收据");
  const c=channel(db,row.source),e=JSON.parse(row.payload),prior=JSON.parse(row.result);
  must(["clarify","observed","collected","context","ignored","blocked"].includes(prior.status) && !prior.resolved,"该事件已处理");
  must(+bool(p.ignore) + +bool(p.create) + +(p.id!==undefined)===1,"选择 ignore、create 或 id");
  const note=text(p.text,"本机澄清或忽略理由");
  let result;
  if(p.ignore) result={status:"ignored"};
  else {
    const to=address(c,e);
    const combined=(e.text ?? e.type ?? e.kind)+"\n本机澄清："+note;
    if(p.create) {
      must(!directed(e),"控制消息或线索必须明确原工单");
      result=createFrom(api,c,e,combined,true,asksToWait(note)?note:undefined);
    } else {
      const id=key(p.id,"id");
      if(directed(e)) {
        must(e.actor.kind==="person" && c.actors.includes(e.actor.id),"原操作者无权处理此操作");
        must((!e.id || e.id===id) && related(db,to).includes(id),"请核对原消息指向并先绑定目标工单");
        // Choosing the destination does not change the sender or their actual words.
        result=deliver(api,e,id);
      } else {
        bind(api,c,to,id);
        result=deliver(api,e,id,"local-operator",combined);
      }
      if(asksToWait(note)) {
        // Same transaction as resolution. No worker can claim an intervening wake.
        const held=api.run("pause",{id,text:note},{kind:"local",actor:"operator",source:"resolve"});
        result={...result,status:"paused",hold:held.hold.id};
      }
      const ticket=api.get(id);
      (ticket.clarifications??=[]).push({receiptId:row.receipt,note,source:e.source,event:e.eventId});
      api.save(ticket,"listener.resolved",{receiptId:row.receipt,note,original:e});
    }
  }
  must(result.status!=="blocked" || directed(e),"未能投递，请核对工单状态后重试");
  const final={...result,resolved:true,note,previous:prior.status};
  db.query("UPDATE inbound SET result=? WHERE receipt=?").run(JSON.stringify(final),row.receipt);
  return {...final,receiptId:row.receipt};
}

// A binding permits inbound context. Only the ticket's single original thread
// may receive replies, and only while all three grants still agree.
function destination(api,t) {
  const o=originOf(api.db,t.id);
  if(!o?.reply || t.phase==="stopped" || api.effective(t).reply!=="origin") return null;
  const c=JSON.parse(api.db.query("SELECT config FROM channels WHERE source=?").get(o.source).config);
  if(c.project!==t.project || c.user!==(t.user ?? "default") || !canSend(c,o.space)) return null;
  return {source:o.source,space:o.space,thread:o.thread};
}
function current(api,row) {
  const t=api.get(row.id),m=JSON.parse(row.message);
  if(canonical(destination(api,t))!==canonical(m.to)) return false;
  if(m.question) return !t.hold && t.question?.id===m.question;
  if(m.version!=null)
    return ["review","accepted"].includes(t.phase) && t.delivery?.version===m.version && t.delivery?.digest===m.digest;
  return true;
}
function refresh(api,source,id) {
  const {db}=api;
  const rows=db.query(`SELECT * FROM outbound WHERE status IN ('queued','claimed')
    AND (? IS NULL OR source=?) AND (? IS NULL OR id=?)`).all(source??null,source??null,id??null,id??null);
  for(const row of rows) {
    const expired=row.status==="claimed" && row.expires<=Date.now();
    if(!expired && current(api,row)) continue;
    const next=row.status==="claimed" ? "unknown" : "cancelled";
    const reason=expired?"领取超时，先核对是否已发":"问题、交付或回写权限已变化";
    db.query("UPDATE outbound SET status=?,receipt=? WHERE op=?")
      .run(next,JSON.stringify({reason}),row.op);
  }
}
function enqueue(api,t,message) {
  const to=destination(api,t);
  if(!to) return null;
  const body={action:"reply",id:t.id,to,...message};
  // Reobserving the same question/report cannot enqueue another notification.
  const operationId=message.question || message.version!=null
    ? createHash("sha256").update(canonical(body)).digest("hex") : randomUUID();
  api.db.query("INSERT OR IGNORE INTO outbound VALUES (?,?,?,?,'queued',NULL,NULL,?,NULL)")
    .run(operationId,to.source,t.id,JSON.stringify(body),now());
  return {operationId,...body};
}
export function onTicketChange(api,t,action) {
  if(api.effective(t).reply!=="origin")
    api.db.query("UPDATE threads SET reply=0 WHERE id=?").run(t.id);
  refresh(api,null,t.id);
  // Keep direct conversations local. Only an operator can submit reviewed free text.
  if(["ask","resume"].includes(action) && t.question && !t.hold)
    enqueue(api,t,{question:t.question.id,text:t.id+" 有待答问题 "+t.question.id+"，请在原工单核对内容。"});
  if(action==="report" && t.delivery)
    enqueue(api,t,{version:t.delivery.version,digest:t.delivery.digest,
      text:t.id+" 已提交新的交付版本，请在原工单查看。"});
}

function pull(api,p) {
  const {db}=api,c=channel(db,p.source);
  refresh(api,c.source);
  const row=db.query("SELECT * FROM outbound WHERE source=? AND status='queued' ORDER BY rowid LIMIT 1").get(c.source);
  if(!row) return {messages:[]};
  const claim=randomUUID(),expires=Date.now()+60000;
  db.query("UPDATE outbound SET status='claimed',claim=?,expires=? WHERE op=?").run(claim,expires,row.op);
  return {messages:[{...JSON.parse(row.message),operationId:row.op,claim,expires}]};
}
function operation(api,p) {
  const c=channel(api.db,p.source);
  refresh(api,c.source);
  const row=api.db.query("SELECT * FROM outbound WHERE source=? AND op=?")
    .get(c.source,key(p.operationId,"operationId"));
  must(row,"找不到该连接的操作");
  return row;
}
function settle(api,p,reconcile) {
  const {db}=api,row=operation(api,p);
  must(["done","retry","rejected","unknown"].includes(p.status),"无效回执状态");
  const result={status:p.status};
  if(p.status==="done") result.externalId=key(p.externalId,"externalId");
  if(p.reason!==undefined) result.reason=text(p.reason,"reason");
  if(reconcile) {
    must(row.claim===key(p.claim,"claim"),"请核对当前领取批次");
    must(row.status==="unknown" && p.status!=="unknown","仅能核对结果未知的操作");
    result.evidence=text(p.evidence,"核对证据");
  } else {
    const claim=key(p.claim,"claim");
    must(row.claim===claim,"领取凭据已失效");
    const old=db.query("SELECT result FROM settlements WHERE op=? AND claim=?").get(row.op,claim);
    if(old) {
      must(old.result===canonical(result),"同一次领取的回执冲突");
      return {operationId:row.op,status:row.status,duplicate:true};
    }
    must(row.status==="claimed","请核对外部结果");
    db.query("INSERT INTO settlements VALUES (?,?,?)").run(row.op,claim,canonical(result));
  }
  const status=p.status==="retry" ? (current(api,row) ? "queued" : "cancelled") : p.status;
  db.query("UPDATE outbound SET status=?,receipt=? WHERE op=?").run(status,JSON.stringify(result),row.op);
  api.log(row.id,reconcile?"listener.reconcile":"listener.settle",{operationId:row.op,status,result});
  return {operationId:row.op,status};
}

// Only dispatch this API for a trusted local caller. In particular, registration,
// resolution, reviewed text and reconciliation are operator decisions.
export function listenerCommand(api,op,p={}) {
  const {db}=api;
  switch(op) {
    case "listener.register": return register(api,p);
    case "listener.sources": return db.query("SELECT config FROM channels ORDER BY source").all()
      .map(r=>JSON.parse(r.config)).filter(c=>c.user===pref());
    case "listener.bind": {
      const c=channel(db,p.source);
      return bind(api,c,address(c,p),key(p.id,"id"),bool(p.origin));
    }
    case "listener.links": {
      const t=api.get(key(p.id,"id"));
      must((t.user ?? "default")===pref(),"工单属于其他偏好用户");
      return db.query("SELECT * FROM threads WHERE id=?").all(t.id);
    }
    case "listener.ingest": return ingest(api,p);
    case "listener.resolve": return resolveEvent(api,p);
    case "listener.events": {
      const c=channel(db,p.source);
      return db.query("SELECT * FROM inbound WHERE source=? ORDER BY rowid").all(c.source)
        .map(r=>({receiptId:r.receipt,created:r.created,event:JSON.parse(r.payload),...JSON.parse(r.result)}));
    }
    case "listener.allowReply": {
      must(typeof p.allow==="boolean","请明确指定 allow");
      const t=api.get(p.id),o=originOf(db,t.id);
      must(o,"尚未绑定原话题");
      const c=channel(db,o.source);
      if(p.allow) must(canSend(c,o.space) && api.effective(t).reply==="origin","请先核对来源发送权限与工单回写策略");
      db.query("UPDATE threads SET reply=? WHERE id=? AND origin=1").run(+p.allow,t.id);
      refresh(api,null,t.id);
      return {id:t.id,allow:p.allow};
    }
    case "listener.reply": {
      const t=api.get(p.id),o=originOf(db,t.id);
      must(o,"尚未绑定原话题");
      channel(db,o.source);
      const msg=enqueue(api,t,{text:text(p.text,"核准回复正文")});
      must(msg,"此工单未获准向原话题回复");
      return msg;
    }
    case "listener.pull": return pull(api,p);
    case "listener.check": {
      const row=operation(api,p);
      return {allowed:row.status==="claimed" && row.claim===p.claim,status:row.status};
    }
    case "listener.settle": return settle(api,p,false);
    case "listener.reconcile": return settle(api,p,true);
    case "listener.outbox": {
      const c=channel(db,p.source);
      refresh(api,c.source);
      return db.query("SELECT * FROM outbound WHERE source=? ORDER BY rowid").all(c.source)
        .map(r=>({operationId:r.op,...JSON.parse(r.message),status:r.status,
          ...(r.status==="unknown"?{claim:r.claim}:{}),receipt:JSON.parse(r.receipt)}));
    }
    default: throw Error("未知 Listener 操作 "+op);
  }
}
