import {createHash} from "node:crypto";
import {closeSync,fstatSync,openSync,readSync} from "node:fs";
import {directory,identity,requireThat as must,text} from "./common.mjs";
import {defaultAccess} from "./access.mjs";
import {phaseLabel} from "./commands.mjs";
import {userName} from "./preferences.mjs";
import {reportFailures} from "./report-guard.mjs";

const pageSize=40;
const messageScanLimit=2*1024*1024;
const maxMessageLine=512*1024;
const historyActions=[
  "create","run","reserve","bind","progress","ask","answer","propose","pause","resume","feedback",
  "clue","block","unblock","restrict","reopen","stop","report","accept","command","launch-failed",
  "interrupted","uncertain","reconcile","report-stopped","access-adopted","access-tightened","attachment-add","attachment-remove",
];
const actions={
  answer:{fields:["question","text"]},feedback:{fields:["text"]},run:{fields:[]},pause:{fields:["text"]},
  resume:{fields:["hold"]},accept:{fields:["version"]},reopen:{fields:[]},adopt:{fields:[],op:"access.adopt"},
  restrict:{fields:[]},attach:{fields:["name","text"],op:"attachment.add"},detach:{fields:["attachment"],op:"attachment.remove"},
  clue:{fields:["block","text"]},stop:{fields:[]},
};
function record(value) {
  return value && typeof value==="object" && !Array.isArray(value);
}
function fields(value,allowed) {
  must(record(value) && Object.keys(value).every(key=>allowed.includes(key)),"请求包含不支持的字段");
  return value;
}
function ticketId(value) {
  must(typeof value==="string" && /^T[1-9]\d*$/.test(value),"无效工单号");
  return value;
}
function cursor(value) {
  if(value===undefined || value===null) return null;
  must(typeof value==="number" || (typeof value==="string" && /^[1-9]\d*$/.test(value)),"无效分页游标");
  const number=Number(value);
  must(Number.isSafeInteger(number) && number>0,"无效分页游标");
  return number;
}
function publicText(value) {
  if(typeof value!=="string" || /^\s*OSA_(?:WORK|HANDOFF)(?:\s|$)/.test(value)) return null;
  return value.slice(0,16000);
}
function projects(store) {
  return store.run("projects").map(({name,root})=>({name,root}));
}
function column(t) {
  if(t.phase==="stopped") return "stopped";
  if(t.presence==="unknown" || t.presence==="stopping" || t.hold || t.question ||
    ["waiting","review","paused","check"].includes(t.phase) || (t.phase==="accepted" && !t.delivery)) return "attention";
  if(t.phase==="accepted") return "done";
  if(["starting","online"].includes(t.presence) || t.pending.some(action=>action.state==="running")) return "running";
  return "queue";
}
function summary(t) {
  const lane=column(t);
  const label=t.presence==="unknown" ? "占用待核对" :
    lane==="queue" && t.pending.some(action=>action.state==="queued") ? "排队" :
    lane==="queue" && t.phase==="working" ? "待继续" :
    lane==="running" && t.presence==="starting" ? "启动中" : phaseLabel(t);
  return {id:t.id,project:t.project,goal:t.goal,phase:t.phase,column:lane,label,presence:t.presence,
    checkpoint:publicText(t.checkpoint)?.slice(0,320) ?? null,reason:publicText(t.reason)?.slice(0,320) ?? null,
    updated:t.updated,version:t.delivery?.version ?? null};
}
function available(t) {
  const list=[];
  const finished=["accepted","stopped"].includes(t.phase);
  if(t.attachments.length) list.push("detach");
  if(finished) {
    if(t.phase==="accepted") list.push("feedback");
    return [...list,"reopen"];
  }
  list.push("feedback","pause","stop","attach","restrict");
  const settled=!t.pending.length && !t.handoff;
  if(t.presence==="offline" && settled) list.push("adopt");
  if(t.hold) {
    if(settled) list.push("resume");
    return list;
  }
  if(t.phase==="waiting" && t.question) list.push("answer");
  else if(t.phase==="review" && t.delivery && !t.block && settled && t.feedback.every(f=>f.addressedBy)) list.push("accept");
  else if(t.phase==="paused" && t.block && settled && !t.question) list.push("clue");
  else if(!t.block && !t.question && t.phase!=="review" && settled) list.push("run");
  return list;
}
function detail(t) {
  const write=t.access.write==="worktree" && t.workspace?.mode!=="worktree" ? "files" : t.access.write;
  return {...summary(t),rev:t.rev,created:t.created,mandate:t.mandate,dir:t.dir,
    checkpoint:publicText(t.checkpoint),reason:publicText(t.reason),
    question:t.question ? {id:t.question.id,text:publicText(t.question.text)} : null,
    hold:t.hold ? {id:t.hold.id,reason:publicText(t.hold.reason)} : null,
    block:t.block ? {id:t.block.id,reason:publicText(t.block.reason)} : null,
    delivery:t.delivery ? {version:t.delivery.version,summary:publicText(t.delivery.summary),
      checks:publicText(t.delivery.checks),files:t.delivery.files} : null,
    feedback:t.feedback.map(({id,text,at,addressedBy})=>({id,text:publicText(text),at,addressedBy})),
    attachments:t.attachments.map(({id,name,source,bytes})=>({id,name,source,bytes})),
    access:{write,readRoots:t.access.readRoots.map(root=>root.path),commands:Object.keys(t.access.commands)},
    files:write==="readonly"?[]:t.files,
    hasSession:t.historyFilePresent,hosted:t.hosted,mode:t.mode,background:t.background,actions:available(t),
  };
}

export function boardData(store) {
  return {projects:projects(store),tickets:store.run("list").map(summary)};
}

function historyPage(store,id,before) {
  const filters=historyActions.map(()=>"?").join(",");
  const rows=store.db.query(`SELECT seq,time,action,detail FROM history
    WHERE id=? AND (? IS NULL OR seq<?) AND action IN (${filters})
    ORDER BY seq DESC LIMIT ?`).all(id,before,before,...historyActions,pageSize+1);
  const history=rows.slice(0,pageSize).reverse().map(row=>{
    const d=JSON.parse(row.detail);
    let content;
    switch(row.action) {
      case "create":content=d.goal;break;
      case "report":content=[publicText(d.summary),publicText(d.checks)].filter(Boolean).join("\n\n");break;
      case "pause":content=d.hold?.reason;break;
      case "answer":case "ask":case "clue":case "feedback":case "progress":content=d.text;break;
      case "block":case "launch-failed":case "report-stopped":content=d.reason;break;
      default:break;
    }
    const item={seq:row.seq,time:row.time,action:row.action};
    const visible=publicText(content);
    if(visible) item.text=visible;
    if(["report","accept"].includes(row.action) && typeof d.version==="string") item.version=d.version;
    if(["command","attachment-add","attachment-remove"].includes(row.action) && typeof d.name==="string") item.name=d.name;
    if(row.action==="command" && Number.isInteger(d.exitCode)) item.exitCode=d.exitCode;
    return item;
  });
  return {history,nextHistory:rows.length>pageSize ? history[0].seq : null};
}
function visibleMessage(buffer,seq) {
  let entry;
  try {entry=JSON.parse(buffer.toString("utf8"));}
  catch {return null;}
  const message=entry?.message;
  if(entry?.type!=="message" || !["user","assistant"].includes(message?.role) ||
    (message.role==="user" && message.attribution==="agent")) return null;
  const raw=typeof message.content==="string" ? message.content : Array.isArray(message.content)
    ? message.content.filter(part=>part?.type==="text" && typeof part.text==="string").map(part=>part.text).join("\n") : "";
  const body=publicText(raw);
  const timestamp=entry.timestamp ?? message.timestamp;
  return body?.trim() ? {seq,role:message.role,text:body,time:typeof timestamp==="string" || typeof timestamp==="number" ? timestamp : undefined} : null;
}
export function messagesPage(file,before,expected) {
  let fd;
  try { if(file) fd=openSync(file,"r"); }
  catch(error) { if(expected || error.code!=="ENOENT") throw error; }
  if(fd===undefined) return {messages:[],nextMessages:null};
  try {
    if(expected) {
      const buffer=Buffer.alloc(65536);
      const lines=buffer.toString("utf8",0,readSync(fd,buffer,0,buffer.length,0)).split(/\r?\n/);
      let header=JSON.parse(lines.shift());
      if(header.type==="title") header=JSON.parse(lines.shift());
      must(header.type==="session" && header.id===expected.id &&
        identity(directory(header.cwd))===expected.dirIdentity,"历史与当前会话不匹配");
    }
    const pageEnd=Math.min(before ?? Infinity,fstatSync(fd).size);
    let right=pageEnd, scanned=0, next=null;
    let suffix=Buffer.alloc(0), oversize=false, oldestScanned=right;
    const newest=[];
    while(right>0) {
      const start=Math.max(0,right-65536);
      const buffer=Buffer.allocUnsafe(right-start);
      const size=readSync(fd,buffer,0,buffer.length,start);
      const data=buffer.subarray(0,size);
      let end=data.length;
      for(let lf=end ? data.lastIndexOf(10,end-1) : -1;lf>=0;lf=lf ? data.lastIndexOf(10,lf-1) : -1) {
        const seq=start+lf+1;
        const part=data.subarray(lf+1,end);
        if(!oversize && part.length+suffix.length<=maxMessageLine) {
          const message=visibleMessage(suffix.length ? Buffer.concat([part,suffix]) : part,seq);
          if(message) {
            if(newest.length===pageSize) {
              const nextMessages=newest.at(-1).seq;
              return {messages:newest.reverse(),nextMessages};
            }
            newest.push(message);
          }
        }
        oldestScanned=seq;
        suffix=Buffer.alloc(0);oversize=false;
        end=lf;
      }
      if(!oversize && end+suffix.length<=maxMessageLine) {
        if(end) suffix=Buffer.concat([data.subarray(0,end),suffix]);
      } else {suffix=Buffer.alloc(0);oversize=true;}
      scanned+=right-start;
      right=start;
      if(right>0 && scanned>=messageScanLimit) {next=oldestScanned<pageEnd && oldestScanned>right ? oldestScanned : right;break;}
    }
    if(!right && !oversize && suffix.length) {
      const first=visibleMessage(suffix,0);
      if(first && newest.length===pageSize) next=newest.at(-1).seq;
      else if(first) newest.push(first);
    }
    return {messages:newest.reverse(),nextMessages:next};
  } finally {closeSync(fd);}
}
export function workerMessages(t,before) {
  try {
    return messagesPage(t.session?.file,before,t.session && {id:t.session.id,dirIdentity:t.dirIdentity});
  } catch {
    return {messages:[],nextMessages:null,historyError:"无法读取原会话，请核对历史文件及会话身份"};
  }
}

export function ticketData(store,id,{historyBefore,messagesBefore}={}) {
  id=ticketId(id);
  const t=store.run("show",{id});
  return {ticket:detail(t),reportFailures:reportFailures(store,id),...historyPage(store,id,cursor(historyBefore)),
    ...workerMessages(t,cursor(messagesBefore))};
}

export function workbenchAction(store,id,input) {
  id=ticketId(id);
  must(record(input) && typeof input.action==="string" && Object.hasOwn(actions,input.action),"不支持的工单操作");
  const {op=input.action,fields:args}=actions[input.action];
  fields(input,["action","rev",...args]);
  const params={id};
  for(const key of args) {
    if(input.action==="pause" && key==="text" && input.text===undefined) continue;
    params[key]=input.action==="attach" && key==="text" ? input[key] : text(input[key],key);
  }
  let t;
  if(input.rev!==undefined) {
    must(Number.isSafeInteger(input.rev) && input.rev>0,"无效工单版本");
    if(op==="accept") {
      // Acceptance may commit withdrawal of stale evidence before reporting
      // an error. Let its own transaction and delivery-version check stand.
      must(store.get(id).rev===input.rev,"工单已变化，请刷新后重试");
      t=store.run(op,params);
    } else {
      t=store.db.transaction(()=>{
        must(store.get(id).rev===input.rev,"工单已变化，请刷新后重试");
        return store.run(op,params);
      }).immediate();
    }
  } else t=store.run(op,params);
  return {ticket:detail(t)};
}

function permissionSettings(value=defaultAccess) {
  return {write:value.write,readRoots:value.readRoots.map(root=>root.path),
    commands:Object.fromEntries(Object.entries(value.commands).map(([name,{executable,args}])=>[name,{executable,args}]))};
}
const projectPolicyFields=["workspace","split","wake","proactive","writable","autonomy"];
const versionOf=value=>createHash("sha256").update(JSON.stringify(value)).digest("base64url");

function readSettings(store,project) {
  const rows=store.run("projects");
  const selected=project!==undefined && project!==null && project!=="";
  const entry=selected ? rows.find(row=>row.name===project) : rows[0];
  must(entry || !selected,"项目未登记");
  const projectPolicy=entry ? store.run("policy.show",{project:entry.name}) : null;
  const personalPolicy=store.run("policy.show");
  const values=projectPolicy?.values ?? {};
  const settings=entry?.settings ?? {};
  const user=userName();
  const target=JSON.stringify(["user",user]);
  const personalRevision=store.db.query("SELECT coalesce(max(version),0) AS version FROM policy_changes WHERE target=?")
    .get(target).version;
  const projectLayers=projectPolicy?.layers.map(({scope,overrides})=>[scope,...projectPolicyFields.map(field=>overrides[field])]);
  const versions={
    project:entry ? versionOf([user,entry.name,entry.root,settings,projectLayers]) : null,
    personal:versionOf([target,personalRevision]),
  };
  return {projects:rows.map(({name,root})=>({name,root})),project:entry?.name ?? null,
    permissions:permissionSettings(settings.permissions),
    workspace:{mode:values.workspace ?? "auto",base:settings.base ?? null,branchPrefix:settings.branchPrefix ?? null,guide:settings.guide ?? null},
    dispatch:{split:values.split ?? "independent",wake:values.wake ?? "manual",proactive:values.proactive ?? "observe"},
    personal:{notify:personalPolicy.values.notify},versions};
}
export function settingsData(store,project) {
  return store.db.transaction(()=>readSettings(store,project)).deferred();
}
function requireSettingsVersion(store,input,project) {
  if(input.expectedVersion===undefined) return;
  must(typeof input.expectedVersion==="string" &&
    input.expectedVersion===readSettings(store,project).versions[input.scope],"设置已变化，请重新加载后核对");
}
function applyPolicy(store,scope,context,patch) {
  const input={scope,...context,patch};
  const preview=store.run("policy.preview",input);
  return store.run("policy.apply",{...input,expectedVersion:preview.version,expectedImpact:preview.impact});
}
export function applySettings(store,input) {
  must(record(input) && ["project","personal"].includes(input.scope),"不支持的设置范围");
  return store.db.transaction(()=>{
    if(input.scope==="personal") {
      fields(input,["scope","notify","expectedVersion"]);
      requireSettingsVersion(store,input);
      applyPolicy(store,"user",{},{notify:input.notify});
      return {...readSettings(store),affected:[]};
    }
    fields(input,["scope","project","permissions","workspace","dispatch","expectedVersion"]);
    const project=text(input.project,"项目名",80);
    must(store.run("projects").some(row=>row.name===project),"项目未登记");
    requireSettingsVersion(store,input,project);
    const workspace=input.workspace===undefined ? {} : fields(input.workspace,["mode","base","branchPrefix","guide"]);
    const dispatch=input.dispatch===undefined ? {} : fields(input.dispatch,["split","wake","proactive"]);
    const {mode,...settings}=workspace;
    const policy={...dispatch};
    if(mode!==undefined) policy.workspace=mode;
    if(input.permissions!==undefined) settings.permissions=input.permissions;
    const configured=Object.keys(settings).length ? store.run("project.settings",{project,...settings}) : null;
    const updated=Object.keys(policy).length ? applyPolicy(store,"project",{project},policy) : null;
    const affected=[...(configured?.affected ?? []),...(updated?.affected ?? []).filter(item=>item.tightened.length).map(item=>item.id)];
    return {...readSettings(store,project),affected:[...new Set(affected)]};
  }).immediate();
}
