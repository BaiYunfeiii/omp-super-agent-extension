import {createHash} from "node:crypto";
import {requireThat as must,text} from "./common.mjs";
import {createRouter,routers,routerAction,routerMessagePage} from "./routers.mjs";
import {sessionLease} from "./session-lease.mjs";
import {ensureTerminal,hasTerminal} from "./terminal-client.mjs";
import {workerMessages} from "./workbench-data.mjs";
import {mainRouterId,makeMain} from "./main-router.mjs";

// Assignment IDs authorize Worker calls. Only expose a one-way identifier.
const runId=token=>token ? createHash("sha256").update("run/"+token).digest("hex") : null;
function fields(input,allowed) {
  must(input && Object.keys(input).every(key=>allowed.includes(key)),"请求包含不支持的字段");
}
function worker(store,t,routerId) {
  const owner=store.owner(t.id);
  const runtime=owner && store.db.query("SELECT * FROM worker_runtime WHERE token=?").get(owner.token);
  const mode=!owner ? null : hasTerminal(store,t.id) ? "pty" : t.assignments.at(-1)?.background ? "rpc" : "native";
  const runs=t.assignments.map(a=>{
    const current=owner?.token===a.id;
    return {runId:runId(a.id),pid:current?owner.pid:a.pid??null,sid:a.session?.id??a.candidate?.id??null,
      mode:current?mode:a.mode??(a.background?"rpc":null),started:a.at,ended:a.ended??null,
      status:current?t.presence:a.status??"historical",model:current?runtime?.model:a.model};
  }).reverse();
  return {
    id:t.id,role:"worker",name:t.goal,project:t.project,phase:t.phase,presence:t.presence,mode,
    pid:owner?.pid??null,launcher:owner?.launcher??null,sid:t.session?.id??null,runId:runId(owner?.token),
    seen:owner?.seen??null,updated:t.updated,tickets:[t.id],runs,routerId:routerId??null,
    reason:t.presence==="unknown"?t.hint:t.reason??null,dir:t.dir,pending:t.pending.length,rev:t.rev,
    model:runtime?.model??runs[0]?.model??null,controlPending:runtime?.request??null,
    busy:!!runtime?.busy || t.pending.some(job=>job.state==="running"),
    controllable:!!runtime && !t.handoff,hasSession:t.historyFilePresent,
    permissions:{write:t.access.write==="worktree" && t.workspace?.mode!=="worktree"?"files":t.access.write,
      references:t.access.readRoots.map(root=>root.path),commands:Object.keys(t.access.commands)},
  };
}

function labels(store,row) {
  const meta=store.db.query("SELECT * FROM session_labels WHERE id=?").get(row.id);
  return {...row,name:meta?.name??row.name,favorite:!!meta?.favorite,archived:!!meta?.archived};
}
function origins(list) {
  const result=new Map();
  for(const router of list) for(const id of router.tickets) result.set(id,router.id);
  return result;
}
export function sessionList(store) {
  const main=mainRouterId(store);
  const list=routers(store), byTicket=origins(list);
  const workers=store.run("list").map(t=>worker(store,t,byTicket.get(t.id)));
  return {mainRouterId:main,sessions:[...list,...workers].map(row=>labels(store,row)),
    projects:store.run("projects").map(({name})=>({name})),
    lastRouterId:store.db.query("SELECT value FROM session_preferences WHERE key='lastRouter'").get()?.value??null};
}
function find(store,id) {
  must(/^[RT][1-9]\d*$/.test(id),"无效会话编号");
  const list=routers(store);
  const row=id.startsWith("R")?list.find(r=>r.id===id):worker(store,store.run("show",{id}),origins(list).get(id));
  must(row,"会话不存在");
  return labels(store,row);
}
export function sessionDetail(store,id,cursor) {
  const row=find(store,id);
  const before=cursor===undefined?undefined:Number(cursor);
  must(before===undefined || (Number.isSafeInteger(before) && before>0),"无效分页游标");
  try {
    const page=row.role==="router"?routerMessagePage(store,id,before):workerMessages(store.get(id),before);
    return {...row,...page};
  } catch {
    return {...row,messages:[],nextMessages:null,historyError:"无法读取原会话，请核对历史文件及会话身份"};
  }
}
export function rememberRouter(store,id) {
  store.db.query("INSERT OR REPLACE INTO session_preferences VALUES ('lastRouter',?)").run(id);
}
export function newRouter(store,input) {
  fields(input,["name","project"]);
  const {id}=createRouter(store,input);
  rememberRouter(store,id);
  return {id};
}

function editLabel(store,id,input) {
  const column={rename:"name",favorite:"favorite",archive:"archived"}[input.action];
  const value=column==="name"?text(input.name,"会话名称",120):input.value;
  if(column!=="name") must(typeof value==="boolean","请选择是否启用");
  // Archiving only changes list visibility. Never send a process or ticket command.
  store.db.query("INSERT INTO session_labels(id,"+column+") VALUES (?,?) ON CONFLICT(id) DO UPDATE SET "+
    column+"=excluded."+column).run(id,column==="name"?value:+value);
}

export async function sessionAction(store,id,input,options) {
  const {action}=input;
  must(["rename","favorite","archive","makeMain","start","exit","restart","release"].includes(action),"不支持的会话操作");
  const extra={rename:"name",favorite:"value",archive:"value",release:"evidence"}[action];
  fields(input,["action","runId","rev",extra]);
  const row=find(store,id);
  if(action==="makeMain") return {ok:true,mainRouterId:makeMain(store,id)};
  if(["rename","favorite","archive"].includes(action)) {
    store.db.transaction(()=>{
      if(row.role==="router" && action==="archive" && input.value)
        must(mainRouterId(store)!==id,"请先指定另一位主 Router");
      editLabel(store,id,input);
    }).immediate();
    return {ok:true};
  }
  must(input.runId===(row.runId??null),"运行实例已变化，请刷新");
  if(row.role==="router") {
    await routerAction(store,id,input,options);
    return {ok:true};
  }
  const {owner,t}=store.db.transaction(()=>{
    const t=store.run("show",{id}),owner=store.owner(id);
    must(input.rev===t.rev && input.runId===runId(owner?.token),"工单或运行实例已变化，请刷新");
    if(action==="start") {
      must(!owner && !t.handoff && !["stopped","check"].includes(t.phase),"请先核对工单状态和占用");
    } else if(action==="release") {
      must(owner && t.presence==="unknown","仅可核对失联占用");
    } else {
      must(owner && t.presence==="online" && !t.handoff,"请先核对会话状态");
      must(!t.pending.some(job=>job.state==="running" || job.state==="queued"),"还有待执行工作，请等待完成或先暂停工单");
      must(action!=="restart" || t.phase!=="check","先核对未决动作");
      const changed=store.db.query("UPDATE worker_runtime SET request=? WHERE token=? AND busy=0 AND request IS NULL")
        .run(action,owner.token).changes;
      must(changed===1,"Worker 忙碌、已在退出或尚未支持控制，请刷新后核对");
      store.log(id,"worker-control",{action,runId:input.runId});
    }
    return {owner,t};
  }).immediate();
  if(action==="start") {
    await ensureTerminal(store,id,options.entry,new AbortController().signal,
      {first:true,previous:t.assignments.at(-1)?.id??""});
  } else if(action==="release") {
    const lease=sessionLease(options.command,owner.sid || t.session?.id);
    must(lease==="free","原会话仍被占用或无法确认");
    store.run("release",{id,rev:t.rev,evidence:input.evidence},{kind:"reconciler",token:owner.token,lease});
  }
  return {ok:true};
}
