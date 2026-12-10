import {existsSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {directory,identity,now,requireThat as must,text} from "./common.mjs";
import {captureDelivery} from "./workspace.mjs";
import {prepareTicket} from "./delivery.mjs";
import {digest,pending,interrupt,fileTarget,writeAuthorized} from "./workflow.mjs";

export function inspectUnknown(api,id) {
  const t=api.get(id);
  return {id,rev:t.rev,dir:t.dir,question:t.question,hold:t.hold,block:t.block,reason:t.reason,
    candidate:t.handoff?.candidate,actions:pending(api.db,id).map(job=>{
      if (!job.detail.path) return job;
      try {
        const {path}=fileTarget(t,job.detail.path,api.home,true);
        return {...job,observed:existsSync(path)?digest(readFileSync(path)):null};
      } catch(e) {return {...job,unreadable:e.message};}
    })};
}

export function checkHistory(t) {
  try {
    const contents=readFileSync(t.session.file,"utf8");
    const entries=contents.split(/\r?\n/).filter(x=>x.trim()).map(JSON.parse);
    if(entries[0]?.type==="title") entries.shift();
    const header=entries.shift();
    must(!entries.some(e=>e.type==="session"),"重复会话头");
    must(header.type==="session" && header.id===t.session.id && header.cwd &&
      identity(directory(header.cwd))===t.dirIdentity,"会话头与绑定不符");
    if(!entries.some(e=>e.type==="message" && e.message?.role)) {
      const last=t.assignments?.findLast(a=>a.session?.id===t.session.id);
      must(last?.status==="exited" && last.emptyDigest===digest(contents),"没有可恢复的对话");
    }
    return entries;
  } catch {
    throw Error("原会话缺失、损坏或身份不符，保留原记录。请用 handoff.preview "+t.id+" 核对接续");
  }
}

function proof(api,t) {
  const paths=api.db.query("SELECT detail FROM actions WHERE id=?").all(t.id)
    .map(row=>JSON.parse(row.detail).path).filter(Boolean);
  const missing=[...new Set(paths.filter(name=>!existsSync(join(t.dir,name))))].sort();
  const e=captureDelivery(t.workspace,[...new Set([...paths.filter(name=>!missing.includes(name)),...(t.delivery?.files??[])])]);
  return {digest:digest(JSON.stringify([e.digest,missing])),summary:e.summary,missing};
}

export function previewHandoff(api,id) {
  const t=prepareTicket(api,id);
  must(t.session,"尚无历史会话，请正常启动");
  must(!api.owner(id),"请先退出或核对原占用");
  must(!t.handoff,"已有接续申请，请先完成或核对撤回");
  return {id,rev:t.rev,previous:t.session,dir:t.dir,goal:t.goal,mandate:t.mandate,
    writable:t.writable && api.effective(t).writable,files:t.files,question:t.question,decisions:t.decisions,
    hold:t.hold,block:t.block,holdNotes:t.holdNotes,lastRelease:t.lastRelease,clarifications:t.clarifications,
    checkpoint:t.checkpoint,pending:pending(api.db,id),...proof(api,t)};
}

export function handoffProof(api,id) {
  const t=api.get(id);
  must(t.handoff && t.handoff.digest===proof(api,t).digest,"接续证据变化，请撤回并重新核对");
  return t.rev;
}

export function approveHandoff(api,p) {
  const preview=previewHandoff(api,p.id);
  must(p.rev===preview.rev && p.digest===preview.digest,"批准版本或证据不匹配，请重新预览");
  return api.db.transaction(()=>{
    const t=api.get(p.id);
    must(!api.owner(t.id) && t.rev===p.rev && !t.handoff,"工单已变化");
    t.handoff={rev:t.rev+1,previous:t.session,digest:p.digest,reason:text(p.reason,"核对依据"),at:now()};
    return api.view(api.save(t,"handoff-approved",t.handoff));
  }).immediate();
}

export function bindCandidate(api,t,a) {
  const h=t.handoff;
  must(h && !h.candidate && h.rev===t.rev && a.sid!==h.previous.id,"候选已存在或接续批准过期");
  h.candidate={id:a.sid,file:a.file};
  h.rev=t.rev+1;
  t.assignments.at(-1).candidate=h.candidate;
  api.db.query("UPDATE owners SET state='candidate',pid=?,sid=?,seen=? WHERE id=?").run(a.pid,a.sid,now(),t.id);
  api.save(t,"candidate",{candidate:h.candidate});
  const input={id:t.id,goal:t.goal,previous:h.previous.id,authorization:t.mandate,
    effectiveWriteFiles:t.writable && api.effective(t).writable?t.files:[],dir:t.dir,digest:h.digest,
    decisions:t.decisions,question:t.question,hold:t.hold,block:t.block,feedback:t.feedback,checkpoint:t.checkpoint,
    holdNotes:t.holdNotes,lastRelease:t.lastRelease,clarifications:t.clarifications,
    phase:t.phase,reason:t.reason,unknown:pending(api.db,t.id).filter(x=>x.state==="check"),
    instruction:"仅接收交接事实，不执行、不重发、不解除等待。只用一句话确认收到。"};
  return {handoffInput:"OSA_HANDOFF "+JSON.stringify(input)};
}

export function finishHandoff(api,p,a) {
  const rev=handoffProof(api,p.id);
  return api.db.transaction(()=>{
    const t=api.get(p.id), h=t.handoff, o=api.owner(t.id);
    must(h?.rev===rev && t.rev===rev && o?.state==="candidate" && o.token===a.token &&
      o.pid===a.pid && h.candidate?.id===a.sid && o.sid===a.sid,"绑定或授权已变化，请核对候选");
    const entries=checkHistory({...t,session:h.candidate});
    const start=entries.findLastIndex(e=>e.type==="custom_message" && e.customType==="osa-handoff"
      && typeof e.content==="string" && e.content.startsWith("OSA_HANDOFF ") && e.content.includes(h.previous.id));
    must(start>=0 && entries.slice(start+1).some(e=>e.message?.role==="assistant" &&
      e.message.stopReason==="stop" && e.message.content?.some(c=>c.type==="text" && c.text?.trim())),
      "交接事实或确认回复尚未完整落盘");
    t.session=h.candidate;
    t.assignments.at(-1).session=t.session;
    delete t.handoff;
    t.revision++;
    interrupt(api.db,t,"已接续。核对原限制和待办后再明确继续");
    if(t.phase==="working") t.phase="paused";
    api.db.query("UPDATE owners SET state='online',seen=? WHERE id=?").run(now(),t.id);
    return api.view(api.save(t,"handoff-bound",h));
  }).immediate();
}

export function checkCandidate(api,id,a) {
  const rev=handoffProof(api,id),t=api.get(id),o=api.owner(id);
  must(o?.state==="candidate" && o.token===a.token && o.sid===a.sid && t.handoff?.rev===rev &&
    t.rev===rev && t.handoff.candidate?.id===a.sid,"接续已变化，请先退出核对");
}

// The caller must hold the write transaction. Reconciliation preserves old evidence.
export function reconcile(api,t,p) {
  must(!api.owner(t.id),"请先退出 Worker，并核对所有写者");
  must(t.rev===p.rev,"版本已变化，请先 show 核对");
  const evidence=text(p.evidence,"核对依据");
  if(p.action==="handoff") {
    must(p.result==="cancel","撤回候选请明确选择 cancel");
    must(t.handoff,"没有待核对的接续");
    const retired=t.handoff;
    delete t.handoff;
    return api.view(api.save(t,"handoff-retired",{retired,evidence}));
  }
  const job=pending(api.db,t.id).find(x=>x.action===p.action && x.state==="check");
  must(job,"动作不存在或已处理");
  must(["done","cancel","retry","pause"].includes(p.result),"请选择 done、cancel、retry 或 pause");
  const duringStop=t.phase==="stopped";
  if(p.result==="retry") {
    must(!duringStop && !t.question && !t.handoff && !t.hold && !t.block &&
      pending(api.db,t.id).length===1,"先核对其余动作、限制和问题");
    must(!job.detail.command,"请核对验证命令的实际结果并登记 done 或 cancel，再明确发起下一轮");
    must(!job.detail.path || writeAuthorized(api,t,job.detail.path),
      "原写入权限已失效，请保留暂停或取消旧动作，重新授权后再执行");
  }
  if(p.result!=="pause") api.db.query("UPDATE actions SET state=? WHERE action=? AND state='check'")
    .run(p.result==="done"?"done":"cancelled",job.action);
  const remaining=pending(api.db,t.id);
  t.phase=duringStop?"stopped":remaining.length?"check":t.hold?"paused":t.question?"waiting":"paused";
  if(!duringStop && !t.hold && !t.question && !t.block && !t.handoff &&
    remaining.length && remaining.every(row=>row.state==="queued")) t.phase="working";
  t.reason="已记录核对依据："+evidence;
  if(p.result==="retry") {
    t.phase="working";
    api.db.query("INSERT INTO actions VALUES (?,?,?,'queued',NULL,?,?)")
      .run(crypto.randomUUID(),t.id,t.revision,JSON.stringify({reason:"reassess",prior:job.action,evidence}),now());
  }
  return api.view(api.save(t,"reconcile",{action:job.action,result:p.result,evidence}));
}
