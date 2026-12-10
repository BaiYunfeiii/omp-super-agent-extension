import {checkDir, directory, identity, inside, now, requireThat as must, text} from "./common.mjs";
import {captureDelivery, prepareWorkspace, verifyWorkspace} from "./workspace.mjs";
import {complete, hydrate, pending, worktreeWrite} from "./workflow.mjs";
import {validateReport} from "./report-guard.mjs";

// Preparation can create a branch. Call only after the ticket ID has committed, outside
// any SQLite write transaction. A retry finds the same immutable workspace receipt.
export function prepareTicket(api,id) {
  const {db,get,save,home}=api;
  const t=get(id);
  must(!["stopped","accepted"].includes(t.phase),"已结束的工单不能准备工作目录");
  checkDir(t);
  if(t.workspace) {
    verifyWorkspace(t.workspace);
    must(t.dir===t.workspace.dir,"工作目录与工单不一致");
    return t;
  }
  const plan=t.plan ?? {root:t.dir,mode:"existing"}; // M1/M2 keep their original directory.
  const root=directory(plan.root);
  const project=db.query("SELECT root,identity FROM projects WHERE name=?").get(t.project);
  must(project && project.root===t.root && identity(t.root)===project.identity && inside(t.root,root),
    "请核对已登记项目和工作目录");
  must(!api.owner(t.id) || (plan.mode==="existing" && root===t.dir),"准备新目录前必须先核对原占用");
  const workspace=prepareWorkspace({...plan,root,home,id:t.id});
  return db.transaction(()=>{
    const fresh=get(t.id);
    must(fresh.rev===t.rev,"准备期间工单已变化，请核对后重试。已有目录保留");
    checkDir(fresh);
    fresh.workspace=workspace;
    fresh.dir=workspace.dir;
    fresh.dirIdentity=identity(workspace.dir);
    return save(fresh,"prepare",{dir:workspace.dir,mode:workspace.mode,base:workspace.base,branch:workspace.branch});
  }).immediate();
}

function requireReady(api,op,p,a,t) {
  const {db}=api;
  if(a.kind==="worker") api.verify(t,a);
  if(a.kind==="local" && a.binding) api.verify(t,a.binding);
  must(!t.handoff,"正在接续，请核对候选后再交付");
  if(api.owner(t.id)) must(api.view(t).presence==="online","存在未核实的占用，请先核对写者");
  if(t.workspace) {
    for(const other of db.query("SELECT id,dir,identity FROM owners WHERE id<>?").all(t.id))
      must(other.identity!==t.dirIdentity && !inside(other.dir,t.dir) && !inside(t.dir,other.dir),
        "交付目录仍与 "+other.id+" 的占用重叠，请先核对写者");
  }
  must(!t.question,"还有待答问题，不可交付");
  must(!t.hold && !t.block,"仍有人工等待或技术阻塞，不可交付或验收");
  const remaining=t.feedback.filter(f=>!f.addressedBy).map(f=>f.id);
  const active=pending(db,t.id);
  if(op==="accept") {
    must(t.phase==="review" && t.delivery && t.delivery.version===p.version,"请核对当前待验收版本");
    must(!remaining.length && !active.length,"还有反馈或动作待处理，不能验收");
    return [];
  }
  must(!t.delivery && (a.kind==="local" ? ["open","working","paused"].includes(t.phase) : t.phase==="working"),
    "当前状态不能报告，请先核对或返工");
  validateReport(p);
  const addressed=p.addressed ?? [];
  must(Array.isArray(addressed) && addressed.length===remaining.length &&
    remaining.every(id=>addressed.includes(id)),"请用 addressed 列出并在报告中回应全部未处理反馈 ID："+remaining.join(", "));
  for(const job of active) {
    const currentTurn=a.kind==="worker" && job.state==="running" && job.owner===a.token &&
      !job.detail.path && !job.detail.command;
    const covered=remaining.length && job.state==="queued" && job.detail.reason==="feedback";
    must(currentTurn || covered,"还有待处理或待核对动作："+job.action);
  }
  return active.filter(job=>job.state==="queued").map(job=>job.action);
}

function mayAutoAccept(api,t) {
  if(t.investigation!==true || t.writable || t.files.length || api.effective(t).acceptance!=="auto-readonly") return false;
  if(worktreeWrite(api,t) || Object.keys(api.access(t).commands).length) return false;
  return !api.db.query("SELECT 1 FROM history WHERE id=? AND action IN ('grant','write') LIMIT 1").get(t.id) &&
    !api.db.query(`SELECT 1 FROM actions WHERE id=? AND
      (json_extract(detail,'$.path') IS NOT NULL OR json_extract(detail,'$.command') IS NOT NULL) LIMIT 1`).get(t.id);
}

// The bounded file writer journals an action before writing. Some actions complete
// without incrementing the ticket revision. Check both counters after the file scan.
export function deliver(api,op,p,a) {
  const {db,get,save,view}=api;
  must(op==="report" || op==="accept","未知交付操作");
  must(a.kind==="local" || (op==="report" && a.kind==="worker"),"没有交付或验收权限");
  const initial=hydrate(get(p.id));
  requireReady(api,op,p,a,initial);
  const old=initial.workspace ? initial : hydrate(prepareTicket(api,p.id));
  requireReady(api,op,p,a,old);
  must(old.workspace.dir===old.dir,"工单与交付目录不匹配");
  const who={actor:a.actor ?? a.kind,source:a.source ?? a.kind,session:a.sid};
  const lastAction=()=>db.query("SELECT max(rowid) AS n FROM actions WHERE id=?").get(old.id).n;
  const observed=lastAction();
  let files=old.delivery?.files;
  if(op==="report") {
    must(p.files===undefined || Array.isArray(p.files),"files 必须是相对文件名数组");
    const written=db.query(`SELECT DISTINCT json_extract(detail,'$.path') AS path FROM actions
      WHERE id=? AND state='done' AND json_extract(detail,'$.path') IS NOT NULL`).all(old.id);
    files=[...(p.files ?? []),...written.map(r=>r.path)];
  }
  let evidence, changed;
  try {
    evidence=captureDelivery(old.workspace,files);
    if(op==="accept" && evidence.digest!==old.delivery.digest) changed="交付内容已变化";
  } catch(error) {
    if(op!=="accept") throw error;
    changed="无法核对交付："+error.message;
  }
  const result=db.transaction(()=>{
    const t=hydrate(get(old.id));
    must(t.rev===old.rev && lastAction()===observed,"核对期间工单或动作已变化，请刷新后重试");
    const covered=requireReady(api,op,p,a,t);
    if(!changed) checkDir(t);
    if(op==="accept") {
      if(changed) {
        t.delivery=null;
        t.phase="paused";
        t.reason=changed+"，请核对后重新报告";
        return view(save(t,"invalidate",{...who,version:p.version,reason:t.reason}));
      }
      t.phase="accepted";
      t.reason=null;
      t.delivery.acceptedAt=now();
      return view(save(t,"accept",{...who,version:p.version,digest:evidence.digest}));
    }
    const summary=text(p.summary,"交付摘要"), checks=text(p.checks,"验证结果和未验证项");
    t.checkpoint=summary+"\n检查："+checks;
    if(a.kind==="worker") complete(db,t,a.token);
    for(const action of covered) db.query("UPDATE actions SET state='done' WHERE action=?").run(action);
    const auto=mayAutoAccept(api,t);
    t.deliverySerial=(t.deliverySerial ?? 0)+1;
    const version="V"+t.deliverySerial;
    const addressed=p.addressed ?? [];
    for(const f of t.feedback) if(addressed.includes(f.id)) f.addressedBy=version;
    t.delivery={version,summary,checks,digest:evidence.digest,files:evidence.files,evidence,addressed,at:now()};
    if(auto) t.delivery.acceptedAt=t.delivery.at;
    t.phase=auto ? "accepted" : "review";
    t.reason=auto ? null : "请核对并验收 "+version;
    return view(save(t,"report",{...who,...t.delivery,auto}));
  }).immediate();
  if(changed) throw Error(result.reason);
  return result;
}
