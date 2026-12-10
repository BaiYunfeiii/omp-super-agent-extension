import {randomUUID,createHash} from "node:crypto";
import {closeSync,existsSync,fstatSync,lstatSync,mkdirSync,openSync,opendirSync,writeFileSync,fsyncSync,readFileSync,readSync,realpathSync,statSync} from "node:fs";
import {dirname,join,relative,resolve,isAbsolute} from "node:path";
import {checkDir,inside,now,requireThat as must,text} from "./common.mjs";
import {validReadRoot} from "./access.mjs";

export const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
export const workerTextLimit=256*1024;
// Conservative brake for a few common contradictory instructions. Never infer
// a choice, permission or release from wording. Adapters should send structured holds.
export function asksToWait(value) {
  if(typeof value!=="string") return false;
  return value.split(/[，。！？、；,.!?;\n]/u).some(part=>{
    const clause=part.trim().replace(/^(?:但(?:是)?|不过)?\s*(?:请)?(?:先|暂时|暂(?=不))?/u,"");
    return /^(?:等一下|等等|等我(?:确认|通知|决定|放行)|(?:不要|别|不|停止)(?:做|改|修改|实施|执行|动手|开工|继续)|暂停(?:一下|实施|执行|工作|$|\s))/u.test(clause)
      || /^(?:please\s+)?(?:wait|hold off|do not (?:implement|proceed|continue|start))\b/i.test(clause);
  });
}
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
  must(!pending(db,t.id).some(row=>row.detail.command),"先等待验证命令结束或核对其结果");
  db.query("UPDATE actions SET state='done' WHERE id=? AND state='running' AND owner=?").run(t.id,token);
}
export function hydrate(t) {
  t.decisions ??=[]; t.feedback ??=[]; t.files ??=[]; t.question ??=null; t.delivery ??=null;
  t.hold ??=null; t.block ??=null;
  return t;
}
export function workerReadPath(t,input,access,home) {
  checkDir(t);
  const name=text(input,"读取路径",4096);
  must(name===input && !name.startsWith("@") && !name.startsWith("~") &&
    !/^www\./i.test(name) && !/^[A-Za-z][\w+.-]+:/.test(name),
    "请使用工单相对路径或资料目录绝对路径");
  const path=realpathSync.native(resolve(t.dir,name));
  const own=inside(t.dir,path) &&
    (!inside(home,path) || inside(join(home,"workspaces",t.id,"tree"),path));
  if(own) return path;
  const stat=lstatSync(path);
  must(!inside(home,path) && access.readRoots.some(root=>inside(root.path,path) && validReadRoot(root)) &&
    (stat.isDirectory() || (stat.isFile() && stat.nlink===1)),
  "只允许读取工单目录和已授权的资料目录");
  return path;
}

export function readWorkerText(path) {
  must(statSync(path).isFile(),"请选择普通文件");
  const fd=openSync(path,"r");
  try {
    const stat=fstatSync(fd);
    must(stat.isFile() && stat.size<=workerTextLimit,"文件应为不超过 256 KiB 的普通文件");
    const buffer=Buffer.alloc(workerTextLimit+1);
    let size=0;
    while(size<buffer.length) {
      const n=readSync(fd,buffer,size,buffer.length-size,null);
      if(!n) break;
      size+=n;
    }
    must(size<=workerTextLimit,"文件不能超过 256 KiB");
    return new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(0,size));
  } finally {
    closeSync(fd);
  }
}

export function readReference(api,t,input) {
  const path=workerReadPath(t,input,api.access(t),api.home);
  if(!lstatSync(path).isDirectory()) return {path,content:readWorkerText(path)};
  const directory=opendirSync(path);
  const entries=[];
  try {
    for(let entry; entries.length<200 && (entry=directory.readSync());) {
      entries.push({name:entry.name,directory:entry.isDirectory()});
    }
    return {path,entries,truncated:entries.length===200 && directory.readSync()!==null};
  } finally {
    directory.closeSync();
  }
}

export function fileTarget(t,name,home,createParents=false) {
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
      if(e.code==="ENOENT" && (createParents || i===parts.length-1)) break;
      throw e;
    }
    must(!stat.isSymbolicLink() && relative(at,realpathSync.native(at))==="" &&
      (i<parts.length-1 ? stat.isDirectory() : stat.isFile() && stat.nlink===1),"文件必须是工作目录内的普通独立文件");
  }
  return {path,name:parts.join("/")};
}
const hashFile=path=>existsSync(path) ? digest(readFileSync(path)) : null;
export function worktreeWrite(api,t) {
  return api.access(t).write==="worktree" && t.workspace?.mode==="worktree" && t.workspace.dir===t.dir;
}
export function writeAuthorized(api,t,name) {
  return api.effective(t).writable && (worktreeWrite(api,t) ||
    (api.access(t).write!=="readonly" && t.writable && t.files.includes(name)));
}
export function revokeWriteAccess(t) {
  if(t.accessSnapshot) {
    const access=t.accessSnapshot;
    t.accessSnapshot={...access,write:access.write==="worktree"?"files":access.write,commands:{}};
  }
  t.writable=false;
  t.files=[];
}
export function canWrite(api,t,name) {
  must(!t.hold && !t.block,"人工等待或技术阻塞尚未解除");
  const target=fileTarget(t,name,api.home,worktreeWrite(api,t));
  must(api.effective(t).autonomy!=="plan" || t.planApproved,"需要先审核方案并明确批准");
  must(writeAuthorized(api,t,target.name),"没有该文件的写入授权");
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
    must(!active.some(x=>x.state==="check" || x.detail.path || x.detail.command || x.state==="queued"),"存在待处理或待核对动作");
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
      if(worktreeWrite(api,t)) {
        mkdirSync(dirname(path),{recursive:true});
        fileTarget(t,p.path,api.home);
      }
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
  function hold(outcome,reason) {
    t.hold=detail({id:"H"+(t.rev+1),at:now(),reason,outcome});
    (t.holdNotes??=[]).push(t.hold);
    t.planApproved=false;
    t.revision++;
    if(!["accepted","stopped"].includes(t.phase)) {
      t.phase="paused";
      t.delivery=null;
    }
    interrupt(db,t,outcome==="stale"?"原答复已过期，仍执行人工暂停":"人工暂停，等待明确放行");
    return store("pause",{hold:t.hold,question:p.question});
  }
  if(op==="pause" && human) return hold("paused",p.text ? text(p.text,"暂停原因") : "操作者要求等待");
  if(human && ["feedback","clue"].includes(op) && !["accepted","stopped"].includes(t.phase) && asksToWait(p.text)) {
    const note=text(p.text,"等待要求");
    t.feedback.push(detail({id:randomUUID(),text:note,at:now()}));
    return hold("clarify",note);
  }
  if(op==="resume" && a.kind==="local") {
    must(Object.keys(p).every(k=>["id","hold","queue"].includes(k)) &&
      (p.queue===undefined || typeof p.queue==="boolean"),"放行只接受工单、等待编号和可选布尔 queue");
    notStopped();
    must(t.hold && p.hold===t.hold.id,"请先查看并匹配当前人工等待编号");
    must(!t.handoff && !pending(db,t.id).length,"请先核对接续和未决动作");
    const previous=t.hold;
    t.lastRelease={hold:previous.id,notes:[...(t.lastRelease?.notes??[]),...(t.holdNotes??[previous])],at:now()};
    t.holdNotes=[];
    t.hold=null;
    t.reason=null;
    if(t.question) {
      t.question={id:"Q"+(t.rev+1),text:t.question.text,number:0};
      t.phase="waiting";t.reason="仍需明确答复";
    } else if(t.block || p.queue===false) {
      t.phase="paused";t.reason=t.block?"技术阻塞仍在，请提供新线索":"已解除人工等待，尚未派工";
    } else {
      t.phase="working";enqueue(db,t,"resume");
    }
    return store("resume",{hold:previous.id,queued:t.phase==="working"});
  }
  if(human && ["answer","confirm"].includes(op) && p.hold!==undefined) {
    must(typeof p.hold==="boolean","hold 必须是布尔值");
    if(p.hold) op="hold-"+op;
  }
  if(["confirm","hold-confirm"].includes(op))
    must(Object.keys(p).every(k=>["id","question","hold"].includes(k)),"确认候选只接受当前编号，不能附加文字");
  if(["hold-answer","hold-confirm"].includes(op) && human) {
    const q=t.question,confirm=op==="hold-confirm";
    const original=confirm ? p.question : text(p.text,"明确答复");
    text(p.question,"问题或候选编号");
    // Even a losing choice can carry a valid independent instruction to wait.
    if(!q || p.question!==(confirm?q.id+"."+q.number:q.id) || (confirm && !q.candidate) ||
      ["accepted","stopped"].includes(t.phase))
      return hold("stale","未采纳过期选择，仍要求等待："+original);
    const answer=detail({question:q.id,prompt:q.text,text:confirm?q.candidate:original,at:now(),
      candidate:confirm?p.question:undefined,continue:false});
    t.decisions.push(answer);t.question=null;
    return hold("recorded","已记录选择，暂不继续："+answer.text);
  }
  if(op==="restrict" && human) {
    revokeWriteAccess(t);t.revision++;
    if(!["waiting","review","stopped","accepted"].includes(t.phase)) t.phase="paused";
    interrupt(db,t,"写入授权已撤销，请核对后明确继续");
    return store("restrict");
  }
  if(op==="reopen" && a.kind==="local") {
    must(["accepted","stopped"].includes(t.phase),"只有已结束工单需要重开");
    revokeWriteAccess(t);t.revision++;t.delivery=null;t.planApproved=false;
    if(t.question) t.question={id:"Q"+(t.rev+1),text:t.question.text,number:0};
    if(t.hold) t.hold={...t.hold,id:"H"+(t.rev+1)};
    t.phase=pending(db,t.id).length?"check":t.hold?"paused":t.question?"waiting":"paused";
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
  if(op==="block" && a.kind==="worker") {
    must(t.phase==="working" && !t.hold && !t.question,"只能报告进行中工作的技术阻塞");
    must(!pending(db,t.id).some(x=>x.state!=="running" || x.detail.path),"请先核对其他动作或反馈");
    complete(db,t,a.token);
    t.block={id:"B"+(t.rev+1),reason:text(p.text,"已尝试的办法和缺少的条件"),at:now()};
    t.phase="paused";t.reason="技术阻塞，等待新线索";
    return store("block",t.block);
  }
  if(op==="clue" && human) {
    must(t.block && t.block.id===p.block,"请核对当前技术阻塞编号");
    must(!t.hold && !t.question && !t.handoff && t.phase==="paused" && !pending(db,t.id).length,
      "先处理人工等待、接续或未决动作，不能用线索放行");
    t.block.clue=detail({text:text(p.text,"新线索"),at:now()});
    t.block.reviewRevision=t.revision;
    t.phase="working";t.reason="正在只读复评技术阻塞";
    enqueue(db,t,"clue");
    return store("clue",{block:p.block,text:t.block.clue.text});
  }
  if(op==="unblock" && a.kind==="worker") {
    must(t.block?.clue && t.block.reviewRevision===t.revision && !t.hold && !t.question &&
      t.phase==="working" && pending(db,t.id).some(x=>x.state==="running" &&
        x.owner===a.token && x.detail.reason==="clue"),"只有当前线索的复评回合可解除技术阻塞");
    const resolved={block:t.block.id,evidence:text(p.text,"已解除阻塞的依据")};
    t.block=null;t.reason=null;
    return store("unblock",resolved);
  }
  if(op==="approve-plan" && a.kind==="local") {
    must(p.rev===t.rev && t.checkpoint,"请先查看最新方案和工单版本");
    t.planApproved=true;
    return store("plan-approved",{rev:p.rev,checkpoint:t.checkpoint});
  }
  if(op==="grant" && a.kind==="local") {
    must(!t.handoff,"接续期间不能扩大写入权限");
    must(api.effective(t).writable && api.access(t).write!=="readonly","当前策略禁止写入");
    const file=fileTarget(t,p.path,api.home).name;
    must(!pending(db,t.id).length,"已有动作，请先完成或暂停核对");
    if(!t.files.includes(file)) t.files.push(file);
    t.writable=true;t.revision++;
    return store("grant",{file});
  }
  if(op==="feedback" && human) {
    t.planApproved=false;
    const entry=detail({id:randomUUID(),text:text(p.text,"反馈"),at:now()});
    t.feedback.push(entry);
    if(t.delivery) {t.delivery=null;t.phase="paused";t.reason="收到返工意见，请明确继续";}
    if(t.block && t.phase==="working") {
      t.revision++;
      t.phase="paused";
      delete t.block.clue;
      delete t.block.reviewRevision;
      t.block.id="B"+(t.rev+1);
      interrupt(db,t,"复评期间收到新反馈，核对后请按最新编号重新提供线索");
    } else if(t.phase==="working" && !t.question && !t.hold) enqueue(db,t,"feedback");
    return store("feedback",entry);
  }
  if(op==="ask" && (a.kind==="worker" || a.kind==="local")) {
    must(t.phase==="working" && !t.question && !t.hold,"仅进行中的工单可提问");
    // A human decision may itself be needed to resolve a technical block.
    // Keep the block until a fresh clue is checked, even after the answer.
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
    if(op==="answer" && asksToWait(p.text)) return hold("clarify","答复含等待要求，尚未采纳选择："+p.text);
    must(q && !t.hold && t.phase==="waiting","问题已经失效或工单已暂停");
    const confirm=op==="confirm";
    must(p.question===(confirm?q.id+"."+q.number:q.id),"请核对最新问题和候选版本");
    if(confirm && asksToWait(q.candidate)) return hold("clarify","候选含等待要求，尚未采纳选择："+q.candidate);
    const answer=detail({question:q.id,prompt:q.text,text:text(confirm?q.candidate:p.text,"明确答复"),
      candidate:confirm?p.question:undefined,continue:!t.block,at:now()});
    t.decisions.push(answer);t.question=null;t.phase="working";t.reason=null;
    if(t.block) {t.phase="paused";t.reason="已答复，仍需提供技术线索复评";}
    else enqueue(db,t,"decision");
    return store("answer",answer);
  }
  if(op==="run" && a.kind==="local") {
    must(!t.hold,"仍有人工等待，请用 resume 和当前等待编号明确放行");
    must(!t.block || t.question,"仍有技术阻塞，请用 clue 提供新线索");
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
    if(t.phase!=="working" || t.question || t.hold) return null;
    const rows=pending(db,t.id),job=rows.find(x=>x.state==="queued");
    if(!job || rows.some(x=>x.state!=="queued") || (t.block && job.detail.reason!=="clue")) return null;
    if(job.revision!==t.revision) {
      t.phase="paused";interrupt(db,t,"授权版本已变，重新评估");save(t,"stale");
      return null;
    }
    db.query("UPDATE actions SET state='running',owner=? WHERE action=?").run(a.token,job.action);
    return {action:job.action,id:t.id,goal:t.goal,mandate:t.mandate,guide:t.guide,decisions:t.decisions,
      ...(t.externalRequest?{externalRequest:t.externalRequest}:{}),
      reason:job.detail,block:t.block,lastRelease:t.lastRelease,clarifications:t.clarifications,planApproved:!!t.planApproved,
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
