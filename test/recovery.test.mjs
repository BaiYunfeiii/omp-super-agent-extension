import {test,expect} from "bun:test";
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from "node:fs";
import {join,dirname,basename} from "node:path";
import {tmpdir} from "node:os";
import {openStore} from "../src/store.mjs";

function exercise(fn) {
  const root=mkdtempSync(join(tmpdir(),"osa-recover-")),dir=join(root,"work");
  mkdirSync(dir);
  const api=openStore(join(root,"home"));
  try {
    const {run}=api;
    run("project",{name:"p",root:dir});
    const {id}=run("create",{project:"p",goal:"调查，不发布"});
    const user=(op,p={})=>run(op,{id,...p});
    // These deliberately nonexistent PIDs simulate observed process exit.
    const launch={kind:"launcher",pid:2000000000};
    const {token}=run("reserve",{id},launch);
    const a={kind:"worker",token,pid:2000000001,launcher:launch.pid,sid:"old",cwd:dir,file:join(root,"old.jsonl")};
    writeFileSync(a.file,"synthetic");
    run("bind",{id},{...a,kind:"launch-child"});
    const w=(op,p={})=>run(op,{id,...p},a);
    const exit=clean=>run("exit",{id,clean},{...launch,token});
    fn({root,api,user,w,exit,launch,id,token});
  } finally {
    api.close();
    if(dirname(root)===tmpdir() && basename(root).startsWith("osa-recover-"))
      rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

test("Gateway startup fences an abandoned running action once and keeps its ownership evidence",()=>exercise(({api,user,w,id,token})=>{
  user("run");
  const job=w("claim");
  api.checkLostWorkers();
  const t=user("show");
  expect(t.phase).toBe("check");
  expect(t.pending[0]).toMatchObject({action:job.action,state:"check"});
  expect(api.owner(id)).toMatchObject({token,state:"unknown"});
  expect(()=>w("claim")).toThrow();
  api.checkLostWorkers();
  expect(user("show").rev).toBe(t.rev);
}));

test("P5 interrupted action needs separate release and evidence; retry has a fresh ID",()=>exercise(({api,user,w,exit,id,token})=>{
  user("run");
  const job=w("claim");
  exit(false);
  let t=user("show");
  expect(t.phase).toBe("check");
  expect(t.pending[0].state).toBe("check");
  const release={id,rev:t.rev,evidence:"模拟进程已退出，无残留任务"};
  expect(()=>api.run("release",release,{kind:"reconciler",lease:"unknown",token})).toThrow();
  api.run("release",release,{kind:"reconciler",lease:"free",token});
  t=user("show");
  expect(()=>user("run")).toThrow();
  const p={rev:t.rev,action:job.action,result:"retry",evidence:"核对文件后确认可以重新调查"};
  expect(()=>user("reconcile",{...p,evidence:""})).toThrow();
  const retried=user("reconcile",p);
  expect(retried.pending).toHaveLength(1);
  expect(retried.pending[0].action).not.toBe(job.action);
  expect(retried.pending[0].detail.prior).toBe(job.action);
  expect(()=>user("reconcile",p)).toThrow();
}));

test("P6 new authority invalidates a candidate and old approval; original unanswered question survives",()=>exercise(({root,api,user,w,exit,id,launch})=>{
  const q=w("ask",{text:"需要修改吗？"}).question;
  exit(true);
  const p=user("handoff.preview");
  user("handoff",{rev:p.rev,digest:p.digest,reason:"历史受损"});
  const {token}=api.run("reserve",{id},{...launch,expected:"old",lease:"free"});
  const a={kind:"worker",token,pid:2000000001,launcher:launch.pid,sid:"new",cwd:join(root,"work"),file:join(root,"new.jsonl")};
  const {handoffInput}=api.run("bind",{id},{...a,kind:"launch-child"});
  expect(handoffInput).toContain(q.text);
  expect(()=>api.run("write",{id,path:"x",content:"no"},a)).toThrow();
  writeFileSync(a.file,handoffInput);
  user("restrict");
  expect(()=>api.run("finishHandoff",{id},a)).toThrow();
  api.run("exit",{id,clean:true},{...launch,token});
  const t=user("show");
  expect(t.session.id).toBe("old");
  expect(t.question).toEqual(q);
  expect(()=>user("handoff.preview")).toThrow();
  user("reconcile",{rev:t.rev,action:"handoff",result:"cancel",evidence:"候选已退出"});
  expect(()=>user("handoff",{...p,reason:"旧批准"})).toThrow();
  expect(user("handoff.preview").writable).toBe(false);
}));

test("P6 missing work directory is not recreated on recovery",()=>exercise(({root,user,exit})=>{
  exit(true);
  rmSync(join(root,"work"),{recursive:true});
  expect(()=>user("handoff.preview")).toThrow();
  expect(user("show").goal).toContain("不发布");
}));
