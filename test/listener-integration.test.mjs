import {afterEach,beforeEach,expect,test} from "bun:test";
import {spawnSync} from "node:child_process";
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join} from "node:path";
import {openStore} from "../src/store.mjs";
import {format,phaseLabel} from "../src/commands.mjs";

let temp,home,root,store;
const parent=realpathSync(tmpdir()),source="demo-im",project="shop";
const event={version:1,source,space:"group",thread:"returns",eventId:"e1",
  actor:{id:"me",kind:"person"},kind:"request",text:"调查订单取消后仍能打开的问题"};
const run=(op,p={})=>store.run(op,p);
const listen=(op,p={})=>run("listener."+op,p);
function prepareManualReport(id) {
  run("pause",{id});
  run("resume",{id,hold:run("show",{id}).hold.id,queue:false});
}
function configure(patch) {
  const p={scope:"project",project,patch};
  const preview=run("policy.preview",p);
  return run("policy.apply",{...p,expectedVersion:preview.version,expectedImpact:preview.impact});
}
function example(args,input) {
  const r=spawnSync(process.execPath,[join(import.meta.dir,"../examples/listener.mjs"),...args],{
    cwd:temp,env:{...process.env,OSA_HOME:home},input:JSON.stringify(input??{}),
    encoding:"utf8",windowsHide:true,timeout:30000,
  });
  if(r.error || r.status!==0) throw r.error ?? Error(r.stderr || "example failed");
  return JSON.parse(r.stdout);
}
beforeEach(()=>{
  temp=mkdtempSync(join(parent,"osa-listener-"));
  home=join(temp,"state");
  root=join(temp,"project");
  mkdirSync(root);
  store=openStore(home);
  run("project",{name:project,root});
  configure({workspace:"current",reply:"origin"});
  listen("register",{routerId:"direct",source,project,spaces:["group"],actors:["me"],send:true,
    autoRules:[{type:"ci.failed",actorKind:"bot",actor:"build",contains:"main"}]});
});
afterEach(()=>{
  store?.close();
  if(dirname(temp)===parent && basename(temp).startsWith("osa-listener-"))
    rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
});

test("M4/S7 independent CLI adapter receives while OMP is closed; answer returns to the same ticket",()=>{
  store.close();
  store=undefined;
  const first=example(["ingest"],event);
  expect(first.status).toBe("created");
  expect(example(["ingest"],event)).toMatchObject({duplicate:true,receiptId:first.receiptId,id:first.id});
  store=openStore(home);
  const id=first.id;
  expect(run("list")).toHaveLength(1);
  expect(run("show",{id}).writable).toBe(false);
  if(run("show",{id}).phase==="open") run("run",{id});
  run("ask",{id,text:"仅调查还是准备预览？"});
  const question=run("show",{id}).question.id;
  expect(example(["simulate-send",source]).status).toBe("done");
  const answer={...event,eventId:"e2",kind:"answer",question,text:"只调查"};
  expect(example(["ingest"],answer)).toMatchObject({id,status:"answered"});
  expect(example(["ingest"],answer).duplicate).toBe(true);
  expect(run("show",{id}).question).toBeNull();
  expect(run("show",{id}).writable).toBe(false);
  expect(run("list")).toHaveLength(1);
},60000);

test("M4/S4 explicit requests work in off; observe records a match; auto only accepts an exact rule",()=>{
  const ci={...event,kind:"event",type:"ci.failed",actor:{kind:"bot",id:"build"},text:"main failed"};
  expect(listen("ingest",ci)).toMatchObject({status:"observed",wouldAccept:true});
  configure({proactive:"off"});
  expect(listen("ingest",{...ci,eventId:"off"}).status).toBe("ignored");
  expect(listen("ingest",{...event,eventId:"explicit",thread:"other"}).status).toBe("created");
  configure({proactive:"auto"});
  expect(listen("ingest",{...ci,eventId:"miss",text:"branch failed"}).status).toBe("ignored");
  expect(listen("ingest",{...ci,eventId:"hit"}).status).toBe("created");
  expect(run("list")).toHaveLength(2);
});

test("M4/S5 ambiguous thread keeps both tickets unchanged until the operator identifies the order",()=>{
  const a=listen("ingest",event);
  const b=listen("ingest",{...event,eventId:"other",thread:"booking",text:"预约取消"});
  listen("bind",{source,space:event.space,thread:event.thread,id:b.id});
  const note={...event,eventId:"feedback",kind:"feedback",text:"取消后还可打开"};
  const receipt=listen("ingest",note);
  expect(receipt.status).toBe("clarify");
  const rev=run("show",{id:b.id}).rev;
  expect(listen("resolve",{receiptId:receipt.receiptId,id:a.id,text:"订单，只查原因"}).status).toBe("forwarded");
  expect(run("show",{id:b.id}).rev).toBe(rev);
  expect(run("show",{id:a.id}).writable).toBe(false);
  const history=JSON.stringify(run("history",{id:a.id}));
  expect(history).toContain(note.text);
  expect(history).toContain("只查原因");
  expect(run("list")).toHaveLength(2);
});

test("M4/S8 report notices stay on the original thread; unknown delivery requires evidence",()=>{
  const {id}=listen("ingest",event);
  listen("register",{routerId:"direct",source:"board",project,spaces:["private"],actors:["me"]});
  listen("bind",{id,source:"board",space:"private",thread:"card-1"});
  const file="findings.txt";
  writeFileSync(join(root,file),"private evidence");
  prepareManualReport(id);
  run("report",{id,summary:"private summary",checks:"checked locally",files:[file]});
  expect(listen("pull",{source:"board"}).messages).toEqual([]);
  const [m]=listen("pull",{source}).messages;
  expect(m.to).toEqual({source,space:event.space,thread:event.thread});
  expect(m.text).not.toContain("private");
  const ref={source,operationId:m.operationId,claim:m.claim};
  expect(listen("check",ref).allowed).toBe(true);
  listen("settle",{...ref,status:"unknown"});
  expect(listen("pull",{source}).messages).toEqual([]);
  expect(listen("reconcile",{...ref,status:"done",evidence:"simulated platform check",externalId:"p9"}).status).toBe("done");
  expect(listen("pull",{source}).messages).toEqual([]);
});

test("M4/S3 policy withdrawal cancels a queued message even if later relaxed",()=>{
  const {id}=listen("ingest",event);
  if(run("show",{id}).phase==="open") run("run",{id});
  run("ask",{id,text:"只调查？"});
  expect(listen("outbox",{source})[0].status).toBe("queued");
  configure({reply:"local"});
  configure({reply:"origin"});
  expect(listen("pull",{source}).messages).toEqual([]);
  expect(listen("outbox",{source})[0].status).toBe("cancelled");
  expect(run("show",{id}).question).toBeTruthy();
});

test("S6 post-acceptance feedback preserves history, withdraws notice and requires explicit reopen",()=>{
  const {id}=listen("ingest",event);
  prepareManualReport(id);
  run("report",{id,summary:"result",checks:"manual review"});
  run("accept",{id,version:"V1"});
  const response=listen("ingest",{...event,eventId:"rework",kind:"feedback",text:"补充移动端"});
  expect(response.status).toBe("forwarded");
  const t=run("show",{id});
  expect(t.phase).toBe("accepted");
  expect(t.delivery).toBeNull();
  expect(t.pending).toHaveLength(0);
  expect(format(run("list"))).toContain("1 条反馈待处理");
  run("restrict",{id});
  expect(phaseLabel(run("show",{id}))).toContain("1 条反馈待处理");
  expect(run("history",{id}).some(x=>x.action==="accept")).toBe(true);
  expect(listen("pull",{source}).messages).toEqual([]);
  expect(()=>run("run",{id})).toThrow();
  expect(run("reopen",{id}).phase).toBe("paused");
  run("report",{id,summary:"补充移动端",checks:"人工核对",addressed:[t.feedback[0].id]});
  expect(phaseLabel(run("accept",{id,version:"V2"}))).toBe("已验收 · V2");
});

test("S6/S8 an accepted delivery withdrawn after a file change is not new feedback",()=>{
  const {id}=listen("ingest",event);
  prepareManualReport(id);
  const file="report.txt";
  writeFileSync(join(root,file),"reviewed");
  run("report",{id,summary:"result",checks:"manual review",files:[file]});
  run("accept",{id,version:"V1"});
  const [m]=listen("pull",{source}).messages;
  writeFileSync(join(root,file),"changed after acceptance");
  expect(listen("check",{source,operationId:m.operationId,claim:m.claim}).allowed).toBe(false);
  const t=run("show",{id});
  expect(t.phase).toBe("accepted");
  expect(phaseLabel(t)).toBe("历史已验收 · 当前无交付，需核对");
  expect(()=>run("run",{id})).toThrow();
});

test("automatic acceptance and manual acceptance use the same label",()=>{
  configure({acceptance:"auto-readonly"});
  const {id}=run("create",{project,goal:"只查原因",investigation:true});
  const t=run("report",{id,summary:"result",checks:"manual review"});
  expect(phaseLabel(t)).toBe("已验收 · V1");
  expect(phaseLabel(run("feedback",{id,text:"补充说明"}))).toContain("1 条反馈待处理");
});

test("S8 pre-send check notices changes to a delivered file without ticket edits",()=>{
  const {id}=listen("ingest",event);
  prepareManualReport(id);
  const path=join(root,"report.txt");
  writeFileSync(path,"reviewed");
  run("report",{id,summary:"result",checks:"checked",files:["report.txt"]});
  const [m]=listen("pull",{source}).messages;
  writeFileSync(path,"changed");
  const check=listen("check",{source,operationId:m.operationId,claim:m.claim});
  expect(check.allowed).toBe(false);
  expect(run("show",{id}).delivery).toBeNull();
  expect(listen("outbox",{source})[0].status).toBe("unknown");
});

test("S3 revoking a sender freezes pending work; enabling again cannot restore it",()=>{
  run("project.settings",{project,permissions:{
    write:"worktree",commands:{verify:{executable:process.execPath,args:["--version"]}},
  }});
  const {id}=listen("ingest",event);
  expect(run("show",{id}).pending).toHaveLength(1);
  expect(run("show",{id}).access.commands).toHaveProperty("verify");
  for(const actor of ["replacement","me"])
    listen("register",{routerId:"direct",source,project,spaces:["group"],actors:[actor]});
  const t=run("show",{id});
  expect(t.phase).toBe("paused");
  expect(t.pending).toHaveLength(0);
  expect(t.writable).toBe(false);
  expect(t.access.write).toBe("files");
  expect(t.access.commands).toEqual({});
});

test("S3 restricting writes does not strand an unchanged review",()=>{
  const {id}=run("create",{project,goal:"调查"});
  run("report",{id,summary:"观察记录",checks:"人工核对"});
  expect(run("restrict",{id}).phase).toBe("review");
  expect(run("accept",{id,version:"V1"}).phase).toBe("accepted");
});

test("S8 an earlier reconciliation cannot requeue a later uncertain send",()=>{
  const {id}=listen("ingest",event);
  run("ask",{id,text:"继续？"});
  const take=()=>{
    const [m]=listen("pull",{source}).messages;
    listen("settle",{source,operationId:m.operationId,claim:m.claim,status:"unknown"});
    const [row]=listen("outbox",{source});
    expect(row.claim).toBe(m.claim);
    return {source,operationId:m.operationId,claim:row.claim,status:"retry",evidence:"模拟核实未发"};
  };
  const first=take();
  listen("reconcile",first);
  const second=take();
  expect(second.claim).not.toBe(first.claim);
  expect(()=>listen("reconcile",first)).toThrow();
  expect(listen("pull",{source}).messages).toEqual([]);
});
