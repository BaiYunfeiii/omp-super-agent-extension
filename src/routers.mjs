import {randomUUID} from "node:crypto";
import {closeSync,existsSync,openSync,readSync} from "node:fs";
import {alive,directory,now,requireThat as must,text} from "./common.mjs";
import {ownerPresence} from "./store.mjs";
import {sessionLease} from "./session-lease.mjs";
import {messagesPage} from "./workbench-data.mjs";

export function initRouters({db}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS routers(
      number INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,project TEXT NOT NULL,
      sid TEXT UNIQUE,file TEXT,updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS router_runs(
      runId TEXT PRIMARY KEY,id TEXT NOT NULL,token TEXT,pipe TEXT,secret TEXT,
      launcher INTEGER NOT NULL,pid INTEGER,sid TEXT,state TEXT NOT NULL,busy INTEGER NOT NULL DEFAULT 0,
      started TEXT NOT NULL,seen TEXT NOT NULL,ended TEXT,evidence TEXT,request TEXT,model TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS router_active ON router_runs(id) WHERE ended IS NULL;
    CREATE INDEX IF NOT EXISTS router_history ON router_runs(id,started);
    CREATE TABLE IF NOT EXISTS router_tickets(
      id TEXT NOT NULL,ticket TEXT PRIMARY KEY,request TEXT,runId TEXT NOT NULL);
  `);
}
export function createRouter(store,{name,project}) {
  name=text(name,"会话名称",100);
  project=project ? text(project,"项目名",80) : "";
  must(!project || store.run("projects").some(p=>p.name===project),"请先登记项目");
  const r=store.db.query("INSERT INTO routers(name,project,updated) VALUES (?,?,?)").run(name,project,now());
  return {id:"R"+r.lastInsertRowid};
}
export function routerSession({db},id) {
  must(/^R[1-9]\d*$/.test(id),"无效 Router 编号");
  const r=db.query("SELECT * FROM routers WHERE number=?").get(Number(id.slice(1)));
  must(r,"找不到 Router");
  return r;
}
export const routerOwner=({db},id)=>db.query("SELECT * FROM router_runs WHERE id=? AND ended IS NULL").get(id);
export const lastRouterRun=({db},id)=>db.query("SELECT runId,state FROM router_runs WHERE id=? ORDER BY rowid DESC LIMIT 1").get(id);
export function routers(store) {
  const {db}=store;
  return db.query("SELECT * FROM routers ORDER BY updated DESC,number DESC").all().map(r=>{
    const id="R"+r.number, o=routerOwner(store,id), presence=ownerPresence(o);
    const tickets=db.query("SELECT ticket FROM router_tickets WHERE id=? ORDER BY rowid DESC").all(id).map(t=>t.ticket);
    const runs=db.query("SELECT runId,pid,sid,launcher,started,ended,state AS status,'pty' AS mode,model FROM router_runs WHERE id=? ORDER BY rowid DESC").all(id);
    if(o) runs[0].status=presence;
    return {id,role:"router",name:r.name,project:r.project,mode:"pty",presence,
      phase:presence==="online" ? (o.busy?"working":"idle") : presence,
      pid:o?.pid??null,launcher:o?.launcher??null,sid:r.sid,runId:o?.runId??null,seen:o?.seen??null,
      updated:r.updated,tickets,runs,dir:store.home,model:runs[0]?.model??null};
  });
}

function verifyHistory(store,r) {
  if(!r.sid) return;
  let fd;
  try {
    fd=openSync(r.file,"r");
    const buffer=Buffer.alloc(65536);
    const lines=buffer.toString("utf8",0,readSync(fd,buffer)).split(/\r?\n/);
    let header=JSON.parse(lines.shift());
    if(header.type==="title") header=JSON.parse(lines.shift());
    must(header.type==="session" && header.id===r.sid && directory(header.cwd)===store.home,"会话不符");
  } catch {throw Error("Router 历史缺失、损坏或身份不符，请核对原会话");}
  finally {if(fd!==undefined) closeSync(fd);}
}
export function routerMessages(store,id) {
  return routerMessagePage(store,id).messages;
}
export function routerMessagePage(store,id,before) {
  const r=routerSession(store,id);
  if(!r.file || (!existsSync(r.file) && routerOwner(store,id))) return {messages:[],nextMessages:null};
  verifyHistory(store,r);
  return messagesPage(r.file,before);
}

export function reserveRouter(store,id,{sid,previous,pipe,secret,launcher,lease}) {
  const {db}=store;
  const r=routerSession(store,id);
  must(r.sid===sid && lease==="free","Router 会话已变化、仍被占用或无法确认租约");
  verifyHistory(store,r);
  return db.transaction(()=>{
    must(!routerOwner(store,id) && routerSession(store,id).sid===sid &&
      (lastRouterRun(store,id)?.runId??"")===previous,"Router 已启动或运行记录已变化，请刷新");
    const runId=randomUUID(),token=randomUUID(),at=now();
    db.query(`INSERT INTO router_runs(runId,id,token,pipe,secret,launcher,sid,state,started,seen)
      VALUES(?,?,?,?,?,?,?,'starting',?,?)`).run(runId,id,token,pipe,secret,launcher,sid,at,at);
    db.query("UPDATE routers SET updated=? WHERE number=?").run(at,r.number);
    return {token,runId};
  }).immediate();
}
export function bindRouter(store,id,a) {
  const {db}=store;
  return db.transaction(()=>{
    const r=routerSession(store,id), o=routerOwner(store,id);
    must(o?.state==="starting" && o.token===a.token && o.launcher===a.launcher && a.sid && a.file &&
      (!r.sid || (r.sid===a.sid && r.file===a.file)) && directory(a.cwd)===store.home,"Router 启动身份不匹配");
    db.query("UPDATE routers SET sid=?,file=?,updated=? WHERE number=?").run(a.sid,a.file,now(),r.number);
    db.query("UPDATE router_runs SET pid=?,sid=?,state='online',seen=? WHERE runId=?").run(a.pid,a.sid,now(),o.runId);
    return r.project;
  }).immediate();
}
function checked(store,id,a) {
  const o=routerOwner(store,id);
  must(o && o.token===a.token && o.pid===a.pid && o.launcher===a.launcher && o.sid===a.sid &&
    ["online","stopping"].includes(o.state) && alive(o.launcher)===true,"Router 运行记录已失效");
  return o;
}
export function pulseRouter(store,id,a,busy,model="") {
  const {db}=store;
  return db.transaction(()=>{
    const o=checked(store,id,a);
    const at=now();
    db.query("UPDATE router_runs SET busy=?,seen=?,model=? WHERE runId=?").run(+busy,at,model,o.runId);
    if(busy || o.busy) db.query("INSERT OR REPLACE INTO router_activity VALUES(?,?)").run(o.runId,Date.now());
    if(o.busy!==+busy) db.query("UPDATE routers SET updated=? WHERE number=?").run(at,Number(id.slice(1)));
    return o.state;
  }).immediate();
}

// Commit the causal link in the same SQLite transaction as creation/dispatch.
// Never take the project or the current generation from model-supplied arguments.
export function routerOperation(store,id,binding,op,p,actor) {
  const {db}=store;
  return db.transaction(()=>{
    const o=checked(store,id,binding), {project}=routerSession(store,id);
    must(ownerPresence(o)==="online","Router 正在退出或占用不明");
    if(op==="list" || op==="projects")
      return store.run(op,{},actor).filter(r=>!project || (op==="list"?r.project:r.name)===project);
    if(["delegate","create"].includes(op)) {
      must(!project || project===p.project,"该 Router 不管理此项目");
      const result=store.run(op,p,actor);
      for(const ticket of result.ids ?? [result.id]) {
        const existing=db.query("SELECT id FROM router_tickets WHERE ticket=?").get(ticket);
        must(!existing || existing.id===id,"委托已归属其他 Router");
        if(!existing) db.query("INSERT INTO router_tickets VALUES(?,?,?,?)").run(id,ticket,p.requestId??null,o.runId);
      }
      db.query("UPDATE routers SET updated=? WHERE number=?").run(now(),Number(id.slice(1)));
      return result;
    }
    must(["show","history","transcript","run","answer","feedback","pause","stop","resume","clue","accept",
      "reopen","restrict","confirm","hold-answer","hold-confirm","propose"].includes(op),"请在工作台管理此项");
    const t=store.get(p.id);
    must(!project || project===t.project,"该 Router 不管理此项目");
    return store.run(op,p,actor);
  }).immediate();
}

function finish(store,id,runId,status,evidence=null) {
  const at=now();
  store.db.query("DELETE FROM router_activity WHERE runId=?").run(runId);
  store.db.query(`UPDATE router_runs SET state=?,ended=?,seen=?,evidence=?,token=NULL,secret=NULL,pipe=NULL
    WHERE runId=?`).run(status,at,at,evidence,runId);
  store.db.query("UPDATE routers SET updated=? WHERE number=?").run(at,Number(id.slice(1)));
}
export function exitRouter(store,id,token,clean) {
  return store.db.transaction(()=>{
    const o=routerOwner(store,id);
    must(o && o.token===token,"过期 Router 退出记录");
    if(clean) finish(store,id,o.runId,"exited");
    else store.db.query("UPDATE router_runs SET state='unknown' WHERE runId=?").run(o.runId);
    return clean && o.state==="stopping" && o.request==="restart";
  }).immediate();
}
export async function routerAction(store,id,{action,runId,evidence},{command}={}) {
  must(["exit","restart","release"].includes(action),"未知 Router 操作");
  const observed=routerOwner(store,id);
  must(observed && observed.runId===runId,"运行实例已变化，请刷新");
  const lease=action==="release" ? sessionLease(command,observed.sid) : null;
  store.db.transaction(()=>{
    const o=routerOwner(store,id);
    must(o && o.runId===runId && o.sid===observed.sid,"运行实例已变化，请刷新");
    if(action==="release") {
      must(alive(o.launcher)===false && (!o.pid || alive(o.pid)===false) && lease==="free",
        "原进程仍在，或无法确认会话占用已释放");
      finish(store,id,runId,"released",text(evidence,"所有写者均已退出的核对依据"));
      return;
    }
    must(ownerPresence(o)==="online" && !o.busy,"请等待 Router 空闲并核对占用");
    store.db.query("UPDATE router_runs SET state='stopping',request=? WHERE runId=?").run(action,runId);
  }).immediate();
  return {ok:true};
}
