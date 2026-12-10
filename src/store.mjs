import { Database } from "bun:sqlite";
import {initReportGuard} from "./report-guard.mjs";
import {initRouters} from "./routers.mjs";
import {assign,initQueue} from "./router-queue.mjs";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { configureAccess,defaultAccess,limitAccess } from "./access.mjs";
import { ticketAttachments,attachmentList } from "./ticket-attachments.mjs";
import { runValidationCommand } from "./validation-command.mjs";
import {digest,hydrate,initWorkflow,workflow,controlledWrite,interrupt,pending,asksToWait,revokeWriteAccess,readReference} from "./workflow.mjs";
import {deliver,prepareTicket} from "./delivery.mjs";
import {captureDelivery,isGit,verifyWorkspace} from "./workspace.mjs";
import {initPolicy,resolvePolicy} from "./policy.mjs";
import {effectivePolicy,preferences,userName} from "./preferences.mjs";
import {initListener,listenerCommand,onTicketChange} from "./listener.mjs";
import {previewHandoff,handoffProof,approveHandoff,bindCandidate,finishHandoff,reconcile,checkHistory,checkCandidate,inspectUnknown} from "./recovery.mjs";
import { alive, checkDir, dataHome, directory, identity, inside, local, now, requireThat as must, text } from "./common.mjs";

export function ownerPresence(o) {
  if(!o) return "offline";
  const lastSeen=Date.parse(o.seen);
  if(alive(o.launcher)!==true || (o.pid && alive(o.pid)!==true) || !Number.isFinite(lastSeen) || Date.now()-lastSeen>20000)
    return "unknown";
  return o.state;
}
const wakeError="工单已入队，但后台派工未启动。请重新打开工作台或运行 osa dispatch。";
function webId(value) {
  must(typeof value==="string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value),
    "请提供有效的网页委托标识");
  return value.toLowerCase();
}
function webReceipt(row) {
  return row ? {requestId:row.request_id,project:row.project,request:row.request,
    status:row.status==="pending_router"?"queued":row.status==="active_router"?"routing":row.status,
    ...(row.routerId?{routerId:row.routerId,kind:row.kind,source:row.source,reply:row.reply}:{}),
    ...(row.pid ? {pid:row.pid,started:row.started} : {}),
    ids:JSON.parse(row.ids),...(row.error ? {error:row.error} : {})} : null;
}

export function openStore(home=dataHome()) {
  mkdirSync(home,{recursive:true,mode:0o700});
  home=directory(home);
  const db=new Database(join(home,"osa.sqlite"),{create:true,strict:true});
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS projects(name TEXT PRIMARY KEY,root TEXT NOT NULL,identity TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS project_settings(name TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sequence(n INTEGER PRIMARY KEY AUTOINCREMENT);
    CREATE TABLE IF NOT EXISTS tickets(id TEXT PRIMARY KEY,data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS delegations(request_id TEXT PRIMARY KEY,payload TEXT NOT NULL,ids TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS web_requests(
      request_id TEXT PRIMARY KEY,project TEXT NOT NULL,request TEXT NOT NULL,status TEXT NOT NULL,
      ids TEXT NOT NULL DEFAULT '[]',error TEXT,token TEXT,launcher INTEGER,lease_until INTEGER);
    CREATE INDEX IF NOT EXISTS web_requests_status ON web_requests(status);
    CREATE TABLE IF NOT EXISTS quick_routers(request_id TEXT PRIMARY KEY,pid INTEGER NOT NULL,started TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS dispatch_notices(id TEXT NOT NULL,key TEXT NOT NULL,PRIMARY KEY(id,key));
    CREATE TABLE IF NOT EXISTS owners(id TEXT PRIMARY KEY,token TEXT UNIQUE,dir TEXT,identity TEXT,
      launcher INTEGER,pid INTEGER,sid TEXT,state TEXT,seen TEXT);
    CREATE TABLE IF NOT EXISTS terminals(id TEXT PRIMARY KEY,token TEXT UNIQUE,pipe TEXT,secret TEXT);
    CREATE TABLE IF NOT EXISTS session_labels(id TEXT PRIMARY KEY,name TEXT,favorite INTEGER DEFAULT 0,archived INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS session_preferences(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE IF NOT EXISTS worker_runtime(token TEXT PRIMARY KEY,model TEXT,busy INTEGER,request TEXT);
    CREATE TRIGGER IF NOT EXISTS forget_worker_runtime AFTER DELETE ON owners
      BEGIN DELETE FROM worker_runtime WHERE token=OLD.token; END;
    CREATE TRIGGER IF NOT EXISTS forget_terminal AFTER DELETE ON owners
      BEGIN DELETE FROM terminals WHERE token=OLD.token; END;
    CREATE TABLE IF NOT EXISTS history(seq INTEGER PRIMARY KEY,id TEXT,time TEXT,action TEXT,detail TEXT);
    CREATE INDEX IF NOT EXISTS by_ticket ON history(id,seq);`);
  initWorkflow(db);
  initReportGuard(db);
  initPolicy(db);
  initListener(db);
  initQueue(db);
  const effective=t=>effectivePolicy(db,t);
  const get=id=>{
    const row=db.query("SELECT data FROM tickets WHERE id=?").get(text(id,"工单 ID"));
    must(row,"找不到工单 "+id);
    return hydrate(JSON.parse(row.data));
  };
  const all=()=>db.query("SELECT data FROM tickets ORDER BY rowid DESC").all().map(r=>JSON.parse(r.data));
  const owner=id=>db.query("SELECT * FROM owners WHERE id=?").get(id);
  const webRows=`SELECT w.*,q.pid,q.started,r.routerId,r.kind,r.source,r.reply,r.runId FROM web_requests w
    LEFT JOIN quick_routers q USING(request_id) LEFT JOIN router_requests r USING(request_id)`;
  const webRequest=id=>db.query(webRows+" WHERE request_id=?").get(id);
  const settings=name=>JSON.parse(db.query("SELECT value FROM project_settings WHERE name=?").get(name)?.value ?? "{}");
  function access(t,policy=effective(t)) {
    const result=limitAccess(t.accessSnapshot,settings(t.project).permissions);
    if(!policy.writable) {
      result.write="readonly";
      result.commands={};
    }
    return result;
  }
  const log=(id,action,detail={})=>db.query("INSERT INTO history(id,time,action,detail) VALUES (?,?,?,?)")
    .run(id,now(),action,JSON.stringify(detail));
  function save(t,action,detail={}) {
    const previous=t.rev;
    if(t.phase!=="paused" && t.launchFailure) delete t.launchFailure;
    t.rev++;
    t.updated=now();
    const n=db.query("UPDATE tickets SET data=? WHERE id=? AND json_extract(data,'$.rev')=?")
      .run(JSON.stringify(t),t.id,previous).changes;
    must(n===1,"工单已变化，请刷新后重试");
    log(t.id,action,{rev:t.rev,...detail});
    onTicketChange(api,t,action,detail);
    return t;
  }
  function view(t) {
    const o=owner(t.id);
    const presence=ownerPresence(o);
    const hosted=!!o && !!db.query("SELECT 1 FROM terminals WHERE id=? AND token=?").get(t.id,o.token);
    const background=!!o && !!t.assignments.at(-1)?.background;
    const mode=!o?null:hosted?"pty":background?"rpc":"native";
    const hint=presence==="unknown" ? "占用不明，核对终端和残留写者后再接管" :
      presence==="stopping" ? "停止中，请退出原终端并核对写者" :
      o ? "回到原 Worker 终端" : ["stopped","accepted"].includes(t.phase) ? "请查看历史，继续需明确 reopen" :
      t.handoff?.candidate ? "候选待核对，退出后用 reconcile 核对" :
      !t.handoff && t.session && !existsSync(t.session.file || "") ? "会话文件缺失，先核对再接续" : "osa worker "+t.id;
    const policy=effective(t);
    const jobs=pending(db,t.id);
    return {...hydrate(t),effective:policy,access:access(t,policy),attachments:attachmentList(t),
      listenerWake:policy.wake==="explicit" && jobs.some(row=>row.state==="queued" && !!row.detail.listenerWake),
      pending:jobs,presence,hosted,background,mode,historyFilePresent:!!t.session?.file && existsSync(t.session.file),
      owner:o ? {pid:o.pid,launcher:o.launcher,state:o.state,seen:o.seen}:null,hint};
  }
  function narrowProjectAccess(project,permissions) {
    const affected=[];
    for(const {data} of db.query("SELECT data FROM tickets WHERE json_extract(data,'$.project')=?").all(project)) {
      const t=hydrate(JSON.parse(data)), previous=t.accessSnapshot ?? defaultAccess;
      const narrowed=limitAccess(previous,permissions);
      if(isDeepStrictEqual(previous,narrowed)) continue;
      t.accessSnapshot=narrowed;
      if(narrowed.write==="readonly") {t.writable=false;t.files=[];}
      t.planApproved=false;
      t.revision++;
      if(!["waiting","review","stopped","accepted"].includes(t.phase)) t.phase="paused";
      if(t.phase==="paused" || pending(db,t.id).length) interrupt(db,t,"项目权限已收紧，请核对后继续");
      save(t,"access-tightened",{project,write:narrowed.write});
      affected.push(t.id);
    }
    return affected;
  }
  function create(p,delegation) {
    const project=text(p.project,"项目名",80);
    const pr=db.query("SELECT * FROM projects WHERE name=?").get(project);
    must(pr && identity(pr.root)===pr.identity,"请先登记并核对项目 "+project);
    const dir=directory(p.dir ? resolve(pr.root,p.dir) : pr.root);
    must(inside(pr.root,dir),"目录必须属于已登记项目");
    const id="T"+db.query("INSERT INTO sequence DEFAULT VALUES RETURNING n").get().n;
    const user=userName(),policy=resolvePolicy(db,{id,project,user});
    const preferred={current:"existing",readonly:"existing",worktree:"worktree",research:"research"}[policy.values.workspace];
    const mode=p.mode ?? preferred ?? (p.dir || !isGit(dir) ? "existing" : "worktree");
    must(["existing","worktree","research"].includes(mode),"无效工作目录策略");
    const config=settings(project);
    const permissions=config.permissions ?? defaultAccess;
    const mandate=permissions.write==="worktree" || Object.keys(permissions.commands).length ?
      "按工单有效权限调查和验证" : "只读调查";
    const t={id,project,user,policy,root:pr.root,dir,dirIdentity:identity(dir),guide:config.guide,
      accessSnapshot:permissions,
      plan:{root:dir,mode,base:p.base??config.base,branchPrefix:p.branchPrefix??config.branchPrefix},investigation:p.investigation===true,
      goal:text(p.goal,"目标"),mandate:text(p.mandate || mandate,"授权"),writable:false,
      revision:1,rev:1,phase:"open",hold:null,block:null,session:null,assignments:[],created:now(),updated:now()};
    if(delegation) t.delegation=delegation;
    db.query("INSERT INTO tickets VALUES (?,?)").run(id,JSON.stringify(t));
    log(id,"create",{goal:t.goal,mandate:t.mandate,dir,policy});
    const wait=[t.goal,t.mandate,delegation?.request].find(asksToWait);
    if(wait)
      workflow(api,"pause",{id,text:wait},
        {kind:"local",actor:"caution",source:"intake"},hydrate(t));
    return t;
  }
  function delegate(p,a) {
    const requestId=text(p.requestId,"委托标识",128);
    text(p.request,"原始委托");
    const project=text(p.project,"项目名",80);
    must(Array.isArray(p.goals) && p.goals.length>0,"请提供至少一张委托工单");
    const goals=Array.from(p.goals,goal=>text(goal,"工单目标"));
    const request=p.request;
    const web=webRequest(requestId);
    if(web || a.web) {
      const scope=webContext(a);
      must(scope.requestId===requestId && scope.project===project && scope.request===request,"委托与网页请求不匹配");
    }
    const payload=JSON.stringify({project,request,goals});
    const previous=db.query("SELECT payload,ids FROM delegations WHERE request_id=?").get(requestId);
    if(previous) {
      must(previous.payload===payload,"委托标识已用于其他内容");
      return {requestId,ids:JSON.parse(previous.ids)};
    }
    must(goals.length===1 || resolvePolicy(db,{project,user:userName()}).values.split==="independent",
      "项目拆单偏好要求合并为一张工单");
    const ids=goals.map(goal=>{
      const t=create({project,goal,investigation:true},{requestId,request});
      if(!t.hold) workflow(api,"run",{id:t.id},a,hydrate(t));
      return t.id;
    });
    db.query("INSERT INTO delegations VALUES (?,?,?)").run(requestId,payload,JSON.stringify(ids));
    if(web) db.query(`UPDATE web_requests SET status='dispatched',ids=?,token=NULL,launcher=NULL,lease_until=NULL
      WHERE request_id=?`).run(JSON.stringify(ids),requestId);
    return {requestId,ids};
  }
  function webContext(a) {
    must(a.kind==="local" && !a.binding && a.actor==="router" && a.source==="model" && a.web,
      "仅绑定的 Router 可处理网页委托");
    const row=webRequest(webId(a.web.requestId));
    must(row && !row.source && row.token===a.web.token &&
      row.status==="active_router" && row.runId && row.runId===a.web.runId,
      "网页委托派工已变更，不能继续提交");
    return webReceipt(row);
  }
  function webDispatch(op,p,a) {
    must(a.kind==="local" && !a.binding && a.source!=="model","仅本机工作台可管理网页委托");
    if(op==="web.list") return db.query(webRows+" ORDER BY w.rowid DESC").all().map(webReceipt);

    const id=webId(p.requestId), row=webRequest(id);
    if(op==="web.get") return webReceipt(row);
    if(op==="web.wake") {
      if(row?.status!=="dispatched") return webReceipt(row);
      return webReceipt(db.query("UPDATE web_requests SET error=? WHERE request_id=? RETURNING *")
        .get(p.ready===true?null:wakeError,id));
    }
    if(op==="web.submit") {
      must(Object.keys(p).every(key=>["requestId","project","request"].includes(key)),"网页委托只接受标识、项目和调研请求");
      const project=text(p.project,"项目名",80), request=text(p.request,"调研请求");
      if(row) {
        must(!row.source,"该标识已用于外部请求");
        must(row.project===project && row.request===request,"网页委托标识已用于其他内容");
        return webReceipt(row);
      }
      must(db.query("SELECT 1 FROM projects WHERE name=?").get(project),"请先登记项目 "+project);
      must(!asksToWait(request),"请求含等待条件，请在明确可以开工后再交办");
      must(!db.query("SELECT 1 FROM delegations WHERE request_id=?").get(id),"委托标识已用于其他内容");
      db.query("INSERT INTO web_requests(request_id,project,request,status) VALUES (?,?,?,'pending_router')").run(id,project,request);
      assign(api,id,project);
      return webReceipt(webRequest(id));
    }
    throw Error("未知网页派工操作");
  }
  function queuedLaunch(t) {
    if(t.phase!=="working" || t.hold || t.question || t.handoff) return null;
    const jobs=pending(db,t.id);
    const job=jobs[0];
    return jobs.length===1 && job.state==="queued" && job.revision===t.revision &&
      (t.delegation || (job.detail.listenerWake && effective(t).wake==="explicit")) &&
      (!t.block || job.detail.reason==="clue") ? job : null;
  }
  // A hosted automatic Worker can remain attached after delivery. Its directory
  // stays reserved, but the next queued action must acquire capacity again.
  function usesSlot(t,o) {
    const last=t.assignments.at(-1);
    const presence=ownerPresence(o);
    if(presence==="unknown") return true;
    if(!last?.background) return false;
    if(presence!=="online" || last.mode!=="pty") return true;
    const runtime=db.query("SELECT busy FROM worker_runtime WHERE token=?").get(o.token);
    if(!runtime || runtime.busy) return true;
    return pending(db,t.id).some(job=>job.state==="running" ||
      (job.state==="queued" && job.action===last.autoAction));
  }
  function hasCapacity(except) {
    let used=0;
    for(const o of db.query("SELECT * FROM owners").all())
      if(o.id!==except && usesSlot(get(o.id),o) && ++used>=2) return false;
    return true;
  }
  function requireLaunch(t,a) {
    const action=queuedLaunch(t)?.action;
    must(action && (!a.autoAction || a.autoAction===action),"工单已无可执行的后台派工");
  }
  function failLaunch(t,p) {
    const action=text(p.action,"待派工动作",128);
    const reason=text(p.reason,"启动失败原因",1600);
    if(owner(t.id) || queuedLaunch(t)?.action!==action) return null;
    t.phase="paused";
    t.reason=reason;
    t.launchFailure={action,reason};
    interrupt(db,t,reason);
    return view(save(t,"launch-failed",t.launchFailure));
  }
  function verify(t,a) {
    const o=owner(t.id);
    must(o && o.token===a.token && o.state==="online" && o.sid===a.sid && o.pid===a.pid,
      "当前会话或派工已失效");
    checkDir(t);
    return o;
  }
  function dispatch(op,p,a) {
    const human=a.kind==="local";
    if(op.startsWith("web.")) return webDispatch(op,p,a);
    if(op==="delegate") {
      must(human && !a.binding && a.actor==="router" && a.source==="model","仅已受理委托的 Router 可提交工单");
      return delegate(p,a);
    }
    if(["dispatch.jobs","dispatch.occupied","dispatch.notice","dispatch.fail"].includes(op)) {
      must(human && !a.binding && a.source!=="model","仅本机派工进程可查询队列、登记提醒和记录启动失败");
      if(op==="dispatch.jobs")
        return db.query(`SELECT data FROM tickets WHERE json_type(data,'$.delegation')='object'
          OR json_extract(data,'$.assignments[#-1].autoAction') IS NOT NULL
          OR id IN (SELECT id FROM actions WHERE state='queued' AND json_extract(detail,'$.listenerWake') IS NOT NULL)
          ORDER BY rowid`).all().map(row=>view(JSON.parse(row.data)))
          .filter(t=>t.delegation || t.listenerWake || t.assignments.at(-1)?.autoAction)
          .map(t=>({...t,dispatchRunnable:!!queuedLaunch(t)}));
      if(op==="dispatch.occupied")
        return db.query("SELECT * FROM owners").all().map(o=>{
          const t=get(o.id);
          return {...view(t),backgroundSlot:usesSlot(t,o)};
        });
      const t=get(p.id);
      must(t.delegation || queuedLaunch(t) || t.assignments.at(-1)?.autoAction,"只能处理已委托或允许唤醒的工单");
      if(op==="dispatch.fail") return failLaunch(t,p);
      return db.query("INSERT OR IGNORE INTO dispatch_notices VALUES (?,?)")
        .run(t.id,text(p.key,"提醒键",256)).changes===1;
    }
    if(op.startsWith("policy.") || op.startsWith("listener.")) {
      must(human && !a.binding && a.source!=="model","仅本机操作者可管理策略和连接");
      return op.startsWith("policy.") ? preferences(api,op,p) : listenerCommand(api,op,p);
    }
    if(op==="project") {
      must(human,"仅本机操作者可登记项目");
      const name=text(p.name,"项目名",80), root=directory(p.root);
      must(!/\s/.test(name),"项目名不能含空格");
      db.query("INSERT OR IGNORE INTO projects VALUES (?,?,?)").run(name,root,identity(root));
      const pr=db.query("SELECT * FROM projects WHERE name=?").get(name);
      must(pr.root===root && pr.identity===identity(root),"同名项目已指向其他目录");
      return pr;
    }
    if(op==="project.settings") {
      must(human && !a.binding && a.source!=="model","仅本机操作者可配置项目设置");
      const name=text(p.project,"项目名");
      must(db.query("SELECT 1 FROM projects WHERE name=?").get(name),"项目未登记");
      must(Object.keys(p).every(k=>["project","guide","base","branchPrefix","permissions"].includes(k)),
        "仅支持 guide、base、branchPrefix、permissions");
      const next=settings(name);
      const previous=next.permissions ?? defaultAccess;
      for(const k of ["guide","base","branchPrefix"]) {
        if(p[k]===null) delete next[k];
        else if(p[k]!==undefined) next[k]=text(p[k],k);
      }
      if(p.permissions===null) delete next.permissions;
      else if(p.permissions!==undefined) next.permissions=configureAccess(p.permissions,previous);
      db.query("INSERT OR REPLACE INTO project_settings VALUES (?,?)").run(name,JSON.stringify(next));
      const permissions=next.permissions ?? defaultAccess;
      if(!isDeepStrictEqual(previous,permissions)) {
        const affected=narrowProjectAccess(name,permissions);
        return {project:name,settings:next,applies:affected.length ? "future tickets and live restrictions" : "future tickets",affected};
      }
      return {project:name,settings:next,applies:"future tickets"};
    }
    if(op==="projects" && human) return db.query("SELECT * FROM projects ORDER BY name").all()
      .map(pr=>{
        const config=settings(pr.name);
        if(a.source==="model") delete config.permissions;
        return {...pr,settings:config,policy:resolvePolicy(db,{project:pr.name,user:userName()}).values};
      });
    if(op==="create" && human) return view(create(p));
    if(op==="list" && human) return all().map(view);
    const t=get(p.id);
    const o=owner(t.id);
    if(a.binding) verify(t,a.binding);
    if(["attachment.add","attachment.remove","attachment.read"].includes(op)) return ticketAttachments(api,op,p,a,t);
    if(op==="reference.read") {
      must(a.kind==="worker","仅绑定的 Worker 可读取资料目录");
      verify(t,a);
      return readReference(api,t,p.path);
    }
    if(a.kind==="worker") {
      verify(t,a);
      if(op==="retireAutomatic") {
        const assignment=t.assignments.at(-1);
        if(!assignment?.autoAction || assignment.id!==o.token ||
          pending(db,t.id).some(job=>job.state==="running" || (job.state==="queued" && t.phase!=="check"))) return false;
        return db.query("UPDATE worker_runtime SET request='retire' WHERE token=? AND busy=0 AND request IS NULL")
          .run(o.token).changes===1;
      }
      if(op==="emptyAtShutdown") {
        must(!t.handoff && t.assignments.at(-1)?.id===o.token,"会话已变化");
        t.assignments.at(-1).emptyAtShutdown=true;
        save(t,"empty-session");
        return;
      }
      if(op==="claim" && db.query("SELECT request FROM worker_runtime WHERE token=?").get(o.token)?.request) return null;
      if(op==="claim" && t.assignments.at(-1)?.background && !hasCapacity(t.id)) return null;
      must(["show","history","pulse","ask","block","unblock","claim","progress","report","turnEnd"].includes(op),"Worker 无权执行");
    }
    if(op==="access.adopt") {
      must(human && !a.binding && a.source!=="model","仅本机操作者可让工单采用项目权限");
      must(Object.keys(p).every(key=>key==="id"),"采用项目权限只接受工单号");
      must(!["accepted","stopped"].includes(t.phase) && !o && !t.handoff && !pending(db,t.id).length,
        "请先关闭 Worker，核对接续和待办，再让未结束工单采用项目权限");
      const next=settings(t.project).permissions ?? defaultAccess;
      if(isDeepStrictEqual(t.accessSnapshot ?? defaultAccess,next)) return view(t);
      t.accessSnapshot=next;
      t.planApproved=false;
      t.revision++;
      return view(save(t,"access-adopted",{project:t.project,write:next.write}));
    }
    if(op==="show") return view(t);
    if(op==="reconcile" && human && !a.binding) return reconcile(api,t,p);
    if(op==="history") return db.query("SELECT * FROM history WHERE id=? ORDER BY seq").all(t.id)
      .map(row=>({...row,detail:JSON.parse(row.detail)}));
    if(op==="stop" && human) {
      t.phase="stopped";
      t.revision++;
      interrupt(db,t,"已停止，核对剩余写者后释放");
      db.query("UPDATE owners SET state='stopping' WHERE id=?").run(t.id);
      return view(save(t,"stop",{actor:a.actor}));
    }
    if(op==="reserve" && a.kind==="launcher") {
      must(!o,"已有占用，请查看原终端或核对失联原因");
      must(t.phase!=="stopped","工单已停止");
      if(a.background===true) {
        requireLaunch(t,a);
        must(hasCapacity(),"已有两个后台 Worker，等待可用并发位置");
      }
      checkDir(t);
      if(t.session) {
        if(t.handoff) must(!t.handoff.candidate && t.handoff.rev===t.rev && a.proofRev===t.rev,"接续版本不符，请核对");
        else must(t.session.file && existsSync(t.session.file),"原会话文件缺失，禁止静默新建");
        must(a.expected===t.session.id && a.lease==="free","会话仍占用、状态未知或已变化");
      } else must(!a.expected,"会话已变化");
      for(const other of db.query("SELECT * FROM owners").all())
        must(other.identity!==t.dirIdentity && !inside(other.dir,t.dir) && !inside(t.dir,other.dir),
          "目录与 "+other.id+" 重叠，等待原写者释放");
      const token=randomUUID();
      db.query("INSERT INTO owners VALUES (?,?,?,?,?,NULL,NULL,'starting',?)")
        .run(t.id,token,t.dir,t.dirIdentity,a.pid,now());
      if(a.terminal) {
        must(!t.handoff && a.expected===a.terminal.sid && (t.session?.id ?? null)===a.expected,"原会话已变化，请刷新");
        if(a.terminal.previous!==undefined)
          must((t.assignments.at(-1)?.id ?? "")===a.terminal.previous,"运行实例已变化，请刷新");
        db.query("INSERT INTO terminals VALUES (?,?,?,?)").run(t.id,token,a.terminal.pipe,a.terminal.secret);
      }
      t.assignments.push({id:token,at:now(),dir:t.dir,mode:a.terminal?"pty":a.background?"rpc":"native",
        ...(a.background===true?{background:true}:{}),...(a.autoAction?{autoAction:a.autoAction}:{})});
      if(t.handoff) t.handoff.rev=t.rev+1;
      save(t,"reserve",{token});
      return {ticket:t,token};
    }
    if(op==="bind" && a.kind==="launch-child") {
      must(o?.token===a.token && o.state==="starting" && o.launcher===a.launcher,"启动记录已失效");
      checkDir(t);
      must(directory(a.cwd)===t.dir && a.sid && a.file,"会话目录或持久化设置不符");
      t.assignments.at(-1).pid=a.pid;
      if(t.handoff) return bindCandidate(api,t,a);
      must(!t.session || t.session.id===a.sid,"会话意外分叉，停止派工");
      t.session={id:a.sid,file:a.file};
      t.assignments.at(-1).session=t.session;
      if(t.phase==="open") t.phase="working";
      db.query("UPDATE owners SET state='online',pid=?,sid=?,seen=? WHERE id=?")
        .run(a.pid,a.sid,now(),t.id);
      return view(save(t,"bind",{session:t.session}));
    }
    if(op==="pulse" && a.kind==="worker") {
      db.query("UPDATE owners SET seen=? WHERE id=?").run(now(),t.id);
      if(typeof p.busy!=="boolean") return view(t);
      const {request}=db.query(`INSERT INTO worker_runtime(token,model,busy) VALUES (?,?,?)
        ON CONFLICT(token) DO UPDATE SET model=excluded.model,busy=excluded.busy RETURNING request`)
        .get(o.token,typeof p.model==="string"?p.model.slice(0,160):null,+p.busy);
      return {...view(t),exitRequested:!!request};
    }
    if(op==="exit" && a.kind==="launcher") {
      must(o?.token===a.token && o.launcher===a.pid,"过期退出记录");
      if(pending(db,t.id).some(x=>x.state==="running")) interrupt(db,t,"执行中断，请核对实际结果");
      if(!p.clean) {
        db.query("UPDATE owners SET state='unknown' WHERE id=?").run(t.id);
        return view(save(t,"interrupted"));
      }
      const runtime=db.query("SELECT * FROM worker_runtime WHERE token=?").get(a.token);
      const assignment=t.assignments.at(-1);
      if(assignment.emptyAtShutdown && assignment.session?.file) {
        try {assignment.emptyDigest=digest(readFileSync(assignment.session.file,"utf8"));}
        catch { /* Never infer an empty session from a missing or unreadable file. */ }
      }
      Object.assign(t.assignments.at(-1),{ended:now(),status:"exited",model:runtime?.model});
      db.query("DELETE FROM owners WHERE id=? AND token=?").run(t.id,a.token);
      const result=view(save(t,"exit"));
      if(assignment.autoAction && queuedLaunch(t)?.action===assignment.autoAction)
        return failLaunch(t,{action:assignment.autoAction,reason:"Worker 退出前未领取已排队的工作"});
      if(runtime?.request==="restart" && !["stopped","check"].includes(t.phase)) result.restartRequested=true;
      return result;
    }
    if(op==="release" && a.kind==="reconciler") {
      must(o && t.rev===p.rev && o.token===a.token,"请刷新占用记录");
      must(alive(o.launcher)===false && (!o.pid || alive(o.pid)===false),"原进程仍在或无法确认退出");
      must(!o.sid || a.lease==="free","原会话占用不明或仍在运行");
      const evidence=text(p.evidence,"原进程和所有写入任务均已退出的核对依据");
      if(pending(db,t.id).some(x=>x.state==="running")) interrupt(db,t,"失联动作需要核对");
      Object.assign(t.assignments.at(-1),{ended:now(),status:"released"});
      db.query("DELETE FROM owners WHERE id=? AND token=?").run(t.id,o.token);
      return view(save(t,"release",{evidence}));
    }
    return workflow(api,op,p,a,t);
  }
  const transact=db.transaction(dispatch).immediate;
  function suspendSource(id,source) {
    const t=get(id);
    if(["accepted","stopped"].includes(t.phase)) return;
    t.revision++; revokeWriteAccess(t);
    t.phase="paused";t.delivery=null;
    interrupt(db,t,"来源 "+source+" 的准入收紧，请重新核对");
    save(t,"source-restricted",{source});
  }
  function queueRequest(id,source,event) {
    return run("run",{id},{kind:"local",actor:"accepted-request",source,event});
  }
  function checkSend(p) {
    const result=transact("listener.check",p,local);
    if(!result.allowed) return result;
    const row=db.query("SELECT id,message FROM outbound WHERE op=?").get(p.operationId);
    const m=JSON.parse(row.message);
    if(m.version!=null) {
      const t=get(row.id);
      let valid=false;
      try {valid=captureDelivery(t.workspace,t.delivery.files).digest===m.digest;} catch {}
      if(!valid) {
        return db.transaction(()=>{
          const latest=get(row.id);
          if(latest.delivery?.version===m.version) {
            latest.delivery=null;
            if(!["accepted","stopped"].includes(latest.phase)) latest.phase="paused";
            latest.reason="外发前成果已变化或无法核对。已结束的工单须明确 reopen，再重新报告";
            save(latest,"invalidate",{version:m.version,reason:latest.reason});
          }
          return {allowed:false,status:"check",reason:"交付证据变化，禁止发送"};
        }).immediate();
      }
    }
    return transact("listener.check",p,local);
  }
  function run(op,p={},a=local) {
    if(op==="transcript" && a.kind==="local" && !a.binding) {
      const t=get(p.id);
      must(t.session,"工单还没有会话");
      const file=t.session.file;
      must(file && existsSync(file),"原会话文件缺失，请查看 history");
      const messages=readFileSync(file,"utf8").split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line))
        .filter(e=>["user","assistant"].includes(e.message?.role))
        .map(({message:m})=>({role:m.role,attribution:m.attribution,text:typeof m.content==="string"?m.content:
          (m.content??[]).filter(c=>c.type==="text").map(c=>c.text).join("\n")}))
        .filter(m=>m.text);
      return {id:t.id,session:t.session.id,messages:messages.slice(-30)};
    }
    if(op==="listener.check" && a.kind==="local" && !a.binding) return checkSend(p);
    if(op==="inspect" && a.kind==="local" && !a.binding) return inspectUnknown(api,p.id);
    if(op==="checkCandidate" && a.kind==="worker") return checkCandidate(api,p.id,a);
    if(op==="prepare" && a.kind==="local" && !a.binding) return view(prepareTicket(api,p.id));
    if(op==="handoff.preview" && a.kind==="local" && !a.binding) return previewHandoff(api,p.id);
    if(op==="handoff" && a.kind==="local" && !a.binding) return approveHandoff(api,p);
    if(op==="finishHandoff" && a.kind==="worker") return finishHandoff(api,p,a);
    if(op==="reserve" && a.kind==="launcher") {
      const initial=get(p.id);
      must(initial.phase!=="stopped","工单已停止");
      if(a.background===true) requireLaunch(initial,a);
      // Auto-accepted research can still be discussed in its existing session.
      const viewAccepted=initial.phase==="accepted" && initial.delegation && initial.session &&
        initial.workspace && !a.background;
      const t=viewAccepted ? initial : prepareTicket(api,initial.id);
      if(viewAccepted) verifyWorkspace(t.workspace);
      if(t.session && !t.handoff && !owner(t.id) && a.lease==="free") checkHistory(t);
      if(t.handoff) a={...a,proofRev:handoffProof(api,t.id)};
    }
    if(op==="grant" && a.kind==="local") prepareTicket(api,p.id);
    if(op==="report" || op==="accept") return deliver(api,op,p,a);
    if(op==="checkCommand") {
      const {signal,...command}=p;
      return runValidationCommand(api,command,a,signal);
    }
    if(op==="write") {
      must(a.kind==="worker","只有已绑定 Worker 可调用受控写入");
      verifyWorkspace(get(p.id).workspace);
      return controlledWrite(api,p,a);
    }
    return transact(op,p,a);
  }
  // A dead launcher cannot certify the outcome of its last action. Keep the
  // reservation for explicit release, even if both recorded PIDs disappeared.
  function checkLostWorkers() {
    for(const {id,token,launcher} of db.query("SELECT id,token,launcher FROM owners WHERE state!='unknown'").all()) {
      if(alive(launcher)!==false) continue;
      db.transaction(()=>{
        const current=owner(id);
        if(current?.token!==token || current.state==="unknown" || alive(current.launcher)!==false) return;
        const t=get(id);
        if(pending(db,id).some(job=>job.state==="running")) interrupt(db,t,"启动进程已退出，执行结果待核对");
        db.query("UPDATE owners SET state='unknown' WHERE token=?").run(token);
        save(t,"interrupted",{reason:"启动进程已退出，保留占用待核对"});
      }).immediate();
    }
  }
  const api={db,home,run,get,all,create,save,log,owner,verify,view,effective,access,suspendSource,queueRequest,checkLostWorkers,close:()=>db.close()};
  // 0.4.x represented an operator pause only in history. Later restrictions and
  // reconciliation can replace the reason, so do not infer intent from that string.
  db.transaction(()=>{
    if(db.query("PRAGMA user_version").get().user_version>=1) return;
    for(const row of db.query(`SELECT id FROM tickets WHERE json_type(data,'$.hold') IS NULL`).all()) {
      const last=db.query(`SELECT action,time,detail FROM history WHERE id=? AND
        action IN ('pause','run','resume-wait','report','accept') ORDER BY seq DESC LIMIT 1`).get(row.id);
      if(last?.action!=="pause") continue;
      const t=get(row.id);
      const {actor,source}=JSON.parse(last.detail);
      t.hold={id:"H"+(t.rev+1),actor,source:source || "legacy",at:last.time,
        reason:"升级前曾明确暂停，未找到后续放行记录",outcome:"paused"};
      t.revision++;
      if(!["stopped","accepted","check"].includes(t.phase)) t.phase="paused";
      interrupt(db,t,t.hold.reason);
      save(t,"migrate-hold",{hold:t.hold});
    }
    db.exec("PRAGMA user_version=1");
  }).immediate();
  initRouters(api);
  return api;
}
