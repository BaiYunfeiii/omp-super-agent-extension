import {afterEach,beforeEach,expect,test} from "bun:test";
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from "node:fs";
import {basename,dirname,join} from "node:path";
import {tmpdir} from "node:os";
import {openStore} from "../src/store.mjs";

const parent=realpathSync(tmpdir()),project="practice";
let home,api;
const run=(op,p={})=>api.run(op,p);
const preview=p=>run("policy.preview",p);
const current=id=>run("policy.show",{id});
const create=()=>run("create",{project,goal:"只调查",investigation:true}).id;
function apply(p) {
  const {version,impact}=preview(p);
  return run(p.undo?"policy.undo":"policy.apply",{...p,expectedVersion:version,expectedImpact:impact});
}
function adopt(id,view=run("policy.adopt.preview",{id})) {
  return run("policy.adopt",{id,rev:view.rev,expectedVersion:view.expectedVersion});
}
beforeEach(()=>{
  home=mkdtempSync(join(parent,"osa-policy-live-"));
  api=openStore(join(home,"state"));
  const root=join(home,"project");
  mkdirSync(root);
  run("project",{name:project,root});
});
afterEach(()=>{
  api.close();
  if(dirname(home)===parent && basename(home).startsWith("osa-policy-live-"))
    rmSync(home,{recursive:true,force:true,maxRetries:12,retryDelay:150});
});

test("S2/S3 changing one ticket preference never adopts unrelated future defaults",()=>{
  const id=create(),scope={scope:"ticket",id};
  apply({scope:"project",project,patch:{
    acceptance:"auto-readonly",reply:"origin",workspace:"research",notify:"progress",
  }});
  const p={...scope,patch:{notify:"blocked"}};
  const view=preview(p).affected[0];
  expect(view.adoptedFields).toEqual(["notify"]);
  expect(view.effectiveBefore.notify).toBe("important");
  expect(view.effectiveAfter).toMatchObject({notify:"blocked",acceptance:"manual",reply:"local",workspace:"auto"});
  apply(p);
  expect(current(id).effective).toEqual(view.effectiveAfter);
  expect(current(id).snapshot.versions.notify).toBeGreaterThan(current(id).snapshot.versions.acceptance);
  apply({...scope,patch:{notify:null}});
  expect(current(id).effective).toMatchObject({notify:"progress",acceptance:"manual",reply:"local"});
  apply({...scope,undo:true});
  expect(current(id).effective).toMatchObject({notify:"blocked",acceptance:"manual",reply:"local"});
  apply({...scope,reset:true});
  expect(current(id).effective).toMatchObject({notify:"progress",acceptance:"manual",reply:"local"});
  expect(run("report",{id,summary:"调查结果",checks:"模拟检查"}).phase).toBe("review");
  const future=create();
  expect(current(future).effective).toMatchObject({acceptance:"auto-readonly",reply:"origin",workspace:"research"});
});

test("S3 whole adoption checks both revisions and leaves the prepared work directory unchanged",()=>{
  const id=create();
  const dir=run("prepare",{id}).dir;
  const p={scope:"project",project};
  const first=run("policy.adopt.preview",{id});
  apply({...p,patch:{workspace:"research",notify:"progress"}});
  expect(()=>adopt(id,first)).toThrow("已变化");
  const second=run("policy.adopt.preview",{id});
  run("feedback",{id,text:"补充说明"});
  expect(()=>adopt(id,second)).toThrow("已变化");
  const view=run("policy.adopt.preview",{id});
  expect(view.effectiveAfter.workspace).toBe("research");
  expect(view.actualWorkspace).toBe("existing");
  expect(current(id).effective.notify).toBe("important");
  adopt(id,view);
  expect(current(id).effective).toEqual(view.effectiveAfter);
  expect(run("show",{id}).dir).toBe(dir);
  expect(current(id).actualWorkspace).toBe("existing");
});

test("S3 tightening freezes caps, cancels work and replies; relaxing and adopting never regrant",()=>{
  const shared={scope:"project",project};
  apply({...shared,patch:{reply:"origin"}});
  const id=create(),source="demo";
  run("listener.register",{source,project,spaces:["space"],actors:["me"],send:true});
  run("listener.bind",{source,space:"space",thread:"1",id,origin:true});
  run("listener.reply",{id,text:"approved"});
  run("grant",{id,path:"layout.txt"});
  run("run",{id});
  expect(run("show",{id}).pending).toHaveLength(1);
  const tighten={...shared,patch:{workspace:"readonly",reply:"local"}};
  expect(preview(tighten).affected[0].clearGrant).toBe(true);
  apply(tighten);
  expect(run("show",{id})).toMatchObject({writable:false,files:[],pending:[],phase:"paused"});
  expect(run("listener.outbox",{source})[0].status).toBe("cancelled");
  apply({...shared,undo:true});
  apply({scope:"ticket",id,patch:{notify:"blocked"}});
  expect(current(id).effective).toMatchObject({writable:false,reply:"local"});
  expect(()=>run("grant",{id,path:"layout.txt"})).toThrow();
  adopt(id);
  expect(current(id).effective).toMatchObject({writable:true,reply:"origin"});
  expect(run("show",{id})).toMatchObject({writable:false,files:[],pending:[],phase:"paused"});
  expect(()=>run("listener.reply",{id,text:"still blocked"})).toThrow();
  run("grant",{id,path:"layout.txt"});
  run("listener.allowReply",{id,allow:true});
  expect(run("listener.pull",{source}).messages).toEqual([]);
  expect(run("show",{id}).pending).toEqual([]);
});
