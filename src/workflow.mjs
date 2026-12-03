import {randomUUID,createHash} from "node:crypto";
import {closeSync,existsSync,lstatSync,openSync,writeFileSync,fsyncSync,readFileSync,realpathSync} from "node:fs";
import {join,relative,resolve,isAbsolute} from "node:path";
import {checkDir,inside,now,requireThat as must,text} from "./common.mjs";

export const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
export function initWorkflow(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS actions(
    action TEXT PRIMARY KEY,id TEXT NOT NULL,revision INTEGER NOT NULL,state TEXT NOT NULL,
    owner TEXT,detail TEXT NOT NULL,time TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS actions_ticket ON actions(id,state);`);
}
export function pending(db,id) {
  return db.query("SELECT * FROM actions WHERE id=? AND state IN ('queued','running','check') ORDER BY rowid").all(id)
    .map(r=>({...r,detail:JSON.parse(r.detail)}));
}
function enqueue(db,t,reason) {
  const rows=pending(db,t.id);
  must(!rows.some(r=>r.state==="check"),"先核对未知动作");
  if(rows.some(r=>r.state==="queued")) return;
  db.query("INSERT INTO actions VALUES (?,?,?,'queued',NULL,?,?)")
    .run(randomUUID(),t.id,t.revision,JSON.stringify({reason}),now());
}
export function interrupt(db,t,reason) {
  db.query("UPDATE actions SET state='cancelled' WHERE id=? AND state='queued'").run(t.id);
  db.query("UPDATE actions SET state='check' WHERE id=? AND state='running'").run(t.id);
  if(pending(db,t.id).length && t.phase!=="stopped") t.phase="check";
  t.reason=reason;
}
export function complete(db,t,token) {
  db.query("UPDATE actions SET state='done' WHERE id=? AND state='running' AND owner=?").run(t.id,token);
}
export function hydrate(t) {
  t.decisions ??=[]; t.feedback ??=[]; t.files ??=[]; t.question ??=null; t.delivery ??=null;
  return t;
}
export function fileTarget(t,name,home) {
  checkDir(t);
  name=text(name,"相对文件路径",512);
  const parts=name.replaceAll("\\","/").split("/");
  must(!isAbsolute(name) && parts.every(s=>s && !s.startsWith(".") && !/[<>:"|?*\x00-\x1f]/.test(s)
    && !/[. ]$/.test(s) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s)),"只能授权工作目录内的普通文件");
  const path=resolve(t.dir,...parts);
  must(inside(t.dir,path) && (!inside(home,path) || inside(join(home,"workspaces",t.id,"tree"),path)),"不能修改工单状态目录");
  let at=t.dir;
  for(const [i,part] of parts.entries()) {
    at=join(at,part);
    let stat;
    try {stat=lstatSync(at);} catch(e) {
      if(e.code==="ENOENT" && i===parts.length-1) break;
      throw e;
    }
    must(!stat.isSymbolicLink() && relative(at,realpathSync.native(at))==="" &&
      (i<parts.length-1 ? stat.isDirectory() : stat.isFile() && stat.nlink===1),"文件必须是工作目录内的普通独立文件");
  }
  return {path,name:parts.join("/")};
}
const hashFile=path=>existsSync(path) ? digest(readFileSync(path)) : null;
export function canWrite(api,t,name) {
  const target=fileTarget(t,name,api.home);
  must(api.effective(t).autonomy!=="plan" || t.planApproved,"需要先审核方案并明确批准");
  must(api.effective(t).writable && t.writable && t.files.includes(target.name),"没有该文件的写入授权");
  must(t.phase==="working" && !t.question && !t.delivery,"等待、暂停或评审期间不可写");
  return target;
}

// Called outside a surrounding transaction. Record the attempt before touching disk.
// The final local check serializes this bounded write with revocation by other OSA processes.
export function controlledWrite(api,p,a) {
  const {db,get,verify,log,save}=api;
  const bytes=Buffer.from(p.content,"utf8");
  must(bytes.length<=1024*1024,"单次写入最多 1 MiB");
  const action=randomUUID();
  const expected=db.transaction(()=>{
    const t=get(p.id);verify(t,a);
    const target=canWrite(api,t,p.path);
    const active=pending(db,t.id);
    must(!active.some(x=>x.state==="check" || x.detail.path || x.state==="queued"),"存在待处理或待核对动作");
    const detail={path:target.name,before:hashFile(target.path),after:digest(bytes)};
    db.query("INSERT INTO actions VALUES (?,?,?,'running',?,?,?)")
      .run(action,t.id,t.revision,a.token,JSON.stringify(detail),now());
    return {...detail,revision:t.revision};
  }).immediate();
  try {
    return db.transaction(()=>{
      const t=get(p.id);verify(t,a);
      const {path}=canWrite(api,t,p.path);
      must(t.revision===expected.revision && hashFile(path)===expected.before,"授权或文件已变化");
      must(db.query("SELECT state FROM actions WHERE action=?").get(action)?.state==="running","动作已被撤销");
      const fd=openSync(path,expected.before===null?"wx":"w");
      try {writeFileSync(fd,bytes);fsyncSync(fd);} finally {closeSync(fd);}
      must(hashFile(path)===expected.after,"写入后内容不匹配");
      db.query("UPDATE actions SET state='done' WHERE action=?").run(action);
      log(t.id,"write",{action,...expected});
      return {action,path:expected.path,digest:expected.after};
    }).immediate();
  } catch(e) {
    db.transaction(()=>{
      const t=get(p.id);
      db.query("UPDATE actions SET state='check' WHERE action=? AND state='running'").run(action);
      if(api.owner(t.id)?.token===a.token) {
        interrupt(db,t,"写入结果需核对："+e.message);
        save(t,"uncertain",{action});
      }
    }).immediate();
    throw e;
  }
}

export function workflow(api,op,p,a,t) {
  const {db,save,view,verify}=api;
  const human=a.kind==="local" || a.kind==="external";
  const who={actor:a.actor || a.kind,source:a.source || a.kind,event:a.event,session:a.sid};
  const detail=extra=>({...who,...extra});
  const notStopped=()=>must(!["accepted","stopped"].includes(t.phase),"该工单已结束，需本人明确重开");
  const store=(name,extra={})=>view(save(t,name,detail(extra)));
  if(op==="restrict" && human) {
    t.writable=false;t.files=[];t.revision++;
    if(!["waiting","review","stopped","accepted"].includes(t.phase)) t.phase="paused";
    interrupt(db,t,"写入授权已撤销，请核对后明确继续");
    return store("restrict");
  }
  if(op==="reopen" && a.kind==="local") {
    must(["accepted","stopped"].includes(t.phase),"只有已结束工单需要重开");
    t.revision++;t.delivery=null;t.writable=false;t.files=[];t.planApproved=false;
    if(t.question) t.question={id:"Q"+(t.rev+1),text:t.question.text,number:0};
    t.phase=pending(db,t.id).length?"check":t.question?"waiting":"paused";
    t.reason="已重开，请核对后明确继续";
    return store("reopen");
  }
  if(op==="feedback" && human && t.phase==="accepted") {
    const entry=detail({id:randomUUID(),text:text(p.text,"反馈"),at:now()});
    t.feedback.push(entry);t.delivery=null;
    t.reason="验收后收到新反馈。历史验收保留，已撤下当前交付。继续工作请明确 reopen";
    return store("feedback",entry);
  }
  notStopped();
  if(op==="approve-plan" && a.kind==="local") {
    must(p.rev===t.rev && t.checkpoint,"请先查看最新方案和工单版本");
    t.planApproved=true;
    return store("plan-approved",{rev:p.rev,checkpoint:t.checkpoint});
  }
  if(op==="grant" && a.kind==="local") {
    must(!t.handoff,"接续期间不能扩大写入权限");
    must(api.effective(t).writable,"当前策略禁止写入");
    const file=fileTarget(t,p.path,api.home).name;
    must(!pending(db,t.id).length,"已有动作，请先完成或暂停核对");
    if(!t.files.includes(file)) t.files.push(file);
    t.writable=true;t.revision++;
    return store("grant",{file});
  }
  if(op==="pause" && human) {
    t.delivery=null;
    t.phase="paused";t.revision++;
    interrupt(db,t,"用户暂停");
    return store("pause");
  }
  if(op==="feedback" && human) {
    t.planApproved=false;
    const entry=detail({id:randomUUID(),text:text(p.text,"反馈"),at:now()});
    t.feedback.push(entry);
    if(t.delivery) {t.delivery=null;t.phase="paused";t.reason="收到返工意见，请明确继续";}
    if(t.phase==="working" && !t.question) enqueue(db,t,"feedback");
    return store("feedback",entry);
  }
  if(op==="ask" && (a.kind==="worker" || a.kind==="local")) {
    must(t.phase==="working" && !t.question,"仅进行中的工单可提问");
    if(a.kind==="worker") complete(db,t,a.token);
    else must(!pending(db,t.id).some(x=>x.state==="running"),"当前回合尚未结束");
    db.query("UPDATE actions SET state='cancelled' WHERE id=? AND state='queued'").run(t.id);
    t.question={id:"Q"+(t.rev+1),text:text(p.text,"问题"),number:0};
    t.phase="waiting";t.reason="等明确答复";
    return store("ask",t.question);
  }
  if(op==="propose" && human) {
    must(t.question && t.phase==="waiting","没有当前问题");
    t.question.number++;
    t.question.candidate=text(p.text,"候选答复");
    return store("propose",{question:t.question.id,number:t.question.number});
  }
  if(["answer","confirm"].includes(op) && human) {
    const q=t.question;
    must(q && t.phase==="waiting","问题已经失效或工单已暂停");
    const confirm=op==="confirm";
    must(p.question===(confirm?q.id+"."+q.number:q.id),"请核对最新问题和候选版本");
    const answer=detail({question:q.id,prompt:q.text,text:text(confirm?q.candidate:p.text,"明确答复"),at:now()});
    t.decisions.push(answer);t.question=null;t.phase="working";t.reason=null;
    enqueue(db,t,"decision");
    return store("answer",answer);
  }
  if(op==="run" && a.kind==="local") {
    must(t.phase!=="review","先验收或反馈返工");
    must(!pending(db,t.id).length,"已有待办或未知结果，请先核对");
    t.reason=null;
    if(t.question) {
      if(t.phase!=="waiting") t.question={id:"Q"+(t.rev+1),text:t.question.text,number:0};
      t.phase="waiting";return store("resume-wait");
    }
    t.phase="working";enqueue(db,t,"explicit");
    return store("run");
  }
  if(op==="claim" && a.kind==="worker") {
    verify(t,a);
    if(t.phase!=="working" || t.question) return null;
    const rows=pending(db,t.id),job=rows.find(x=>x.state==="queued");
    if(!job || rows.some(x=>x.state!=="queued")) return null;
    if(job.revision!==t.revision) {
      t.phase="paused";interrupt(db,t,"授权版本已变，重新评估");save(t,"stale");
      return null;
    }
    db.query("UPDATE actions SET state='running',owner=? WHERE action=?").run(a.token,job.action);
    return {action:job.action,id:t.id,goal:t.goal,mandate:t.mandate,guide:t.guide,decisions:t.decisions,
      reason:job.detail,planApproved:!!t.planApproved,
      feedback:t.feedback,files:t.writable && api.effective(t).writable?t.files:[],policy:api.effective(t),checkpoint:t.checkpoint};
  }
  if(op==="progress" && a.kind==="worker") {
    t.planApproved=false;
    t.checkpoint=text(p.text,"进度");
    return store("progress",{text:t.checkpoint});
  }
  if(op==="turnEnd" && a.kind==="worker") {
    if(!pending(db,t.id).some(x=>x.state==="running")) return null;
    interrupt(db,t,"回合结束但没有结构化报告，请核对");
    return store("interrupted");
  }
  throw Error("未知操作或当前角色无权执行 "+op);
}
