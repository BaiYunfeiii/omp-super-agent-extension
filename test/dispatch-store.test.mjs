import {expect,test} from "bun:test";
import {mkdirSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {openStore} from "../src/store.mjs";

const router={kind:"local",actor:"router",source:"model"};
const request={
  requestId:"request-1",
  project:"project",
  request:"  调查现状和测试覆盖率。\n保留原始说明。\n",
  goals:["调查现状","调查测试覆盖率"],
};

function withStore(check) {
  const parent=resolve(tmpdir()),home=mkdtempSync(join(parent,"osa-dispatch-store-"));
  const store=openStore(join(home,"state"));
  try {
    const root=join(home,"project");
    mkdirSync(root);
    store.run("project",{name:"project",root});
    check(store);
  } finally {
    store.close();
    if(dirname(home)===parent && basename(home).startsWith("osa-dispatch-store-"))
      rmSync(home,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}

test("one delegation queues read-only tickets and identical retries return the original receipt",()=>{
  withStore(store=>{
    store.run("create",{project:"project",goal:"手工工单"});
    expect(()=>store.run("delegate",request)).toThrow();
    const receipt=store.run("delegate",request,router);
    const other=openStore(store.home);
    try {
      expect(other.run("delegate",request,router)).toEqual(receipt);
      expect(()=>other.run("delegate",{...request,goals:["其他目标"]},router)).toThrow();
      expect(()=>other.run("dispatch.jobs",{},router)).toThrow();
      const rows=other.run("dispatch.jobs");
      expect(rows.map(t=>t.id)).toEqual(receipt.ids);
      expect(rows.map(t=>t.goal)).toEqual(request.goals);
      for(const t of rows) {
        expect(t.delegation).toEqual({requestId:request.requestId,request:request.request});
        expect(t.investigation).toBe(true);
        expect(t.writable).toBe(false);
        expect(t.phase).toBe("working");
        expect(t.pending).toHaveLength(1);
        expect(t.pending[0].state).toBe("queued");
      }
    } finally {other.close();}
  });
});

test("a failed second insert rolls back the whole delegation and its runnable actions",()=>{
  withStore(store=>{
    store.db.exec(`CREATE TEMP TRIGGER fail_ticket BEFORE INSERT ON tickets
      WHEN json_extract(NEW.data,'$.goal')='调查测试覆盖率'
      BEGIN SELECT RAISE(ABORT,'test failure'); END;`);
    expect(()=>store.run("delegate",request,router)).toThrow();
    expect(store.run("list")).toEqual([]);
    expect(store.db.query("SELECT COUNT(*) AS count FROM actions").get().count).toBe(0);
    store.db.exec("DROP TRIGGER fail_ticket");
    expect(store.run("delegate",request,router).ids).toHaveLength(2);
  });
});

test("the exact original request can hold all split tickets before launch",()=>{
  withStore(store=>{
    const held={...request,request:"先等我确认。之后调查现状和测试覆盖率。"};
    const {ids}=store.run("delegate",held,router);
    expect(store.run("delegate",held,router).ids).toEqual(ids);
    for(const t of store.run("dispatch.jobs")) {
      expect(t.phase).toBe("paused");
      expect(t.hold.reason).toContain("先等我确认");
      expect(t.pending).toEqual([]);
      expect(()=>store.run("reserve",{id:t.id},{kind:"launcher",pid:process.pid,background:true})).toThrow();
    }
  });
});

test("project split preference blocks new multi-ticket plans without invalidating existing receipts",()=>{
  withStore(store=>{
    const previous=store.run("delegate",request,router);
    const choice={scope:"project",project:"project",patch:{split:"together"}};
    const preview=store.run("policy.preview",choice);
    store.run("policy.apply",{...choice,expectedVersion:preview.version});
    expect(store.run("delegate",request,router)).toEqual(previous);
    expect(()=>store.run("delegate",{...request,requestId:"request-2"},router)).toThrow();
    expect(store.run("delegate",{...request,requestId:"request-2",goals:["调查全貌"]},router).ids).toHaveLength(1);
  });
});

test("a launch failure parks only the current ownerless action and explicit run clears it",()=>{
  withStore(store=>{
    const [id]=store.run("delegate",request,router).ids;
    const [job]=store.run("show",{id}).pending;
    const failure={id,action:job.action,reason:"工作目录无法准备"};
    const actor={kind:"launcher",pid:process.pid,background:true};
    expect(store.run("dispatch.fail",{...failure,action:"stale"})).toBeNull();
    const {token}=store.run("reserve",{id},actor);
    expect(store.run("dispatch.fail",failure)).toBeNull();
    store.run("exit",{id,clean:true},{...actor,token});
    const {launchFailure,phase,pending}=store.run("dispatch.fail",failure);
    expect(launchFailure).toEqual({action:job.action,reason:failure.reason});
    expect(phase).toBe("paused");
    expect(pending).toEqual([]);
    const retried=store.run("run",{id});
    expect(retried.launchFailure).toBeUndefined();
    expect(retried.pending[0].action).not.toBe(job.action);
    expect(store.run("dispatch.fail",failure)).toBeNull();
  });
});

test("background owner reservations have a store-wide cap and release their slot on exit",()=>{
  withStore(store=>{
    const ids=["project","project2","project3"].map((project,i)=>{
      if(i>0) {
        const root=join(dirname(store.home),project);
        mkdirSync(root);
        store.run("project",{name:project,root});
      }
      return store.run("delegate",{...request,project,requestId:"request-"+i,goals:["调查"]},router).ids[0];
    });
    const actor={kind:"launcher",pid:process.pid,background:true};
    const other=openStore(store.home);
    try {
      const first=store.run("reserve",{id:ids[0]},actor);
      other.run("reserve",{id:ids[1]},actor);
      expect(()=>store.run("reserve",{id:ids[2]},actor)).toThrow("已有两个后台 Worker");
      other.run("exit",{id:ids[0],clean:true},{...actor,token:first.token});
      expect(store.run("reserve",{id:ids[2]},actor).token).toBeString();
    } finally {other.close();}
  });
});

test("a delegated notice key can be claimed from only one store connection",()=>{
  withStore(store=>{
    const manual=store.run("create",{project:"project",goal:"手工工单"});
    const [id]=store.run("delegate",request,router).ids;
    const other=openStore(store.home);
    try {
      expect(()=>store.run("dispatch.notice",{id:manual.id,key:"report:V1"})).toThrow();
      expect(()=>store.run("dispatch.notice",{id,key:"report:V1"},router)).toThrow();
      expect(store.run("dispatch.notice",{id,key:"report:V1"})).toBe(true);
      expect(other.run("dispatch.notice",{id,key:"report:V1"})).toBe(false);
      expect(other.run("dispatch.notice",{id,key:"report:V2"})).toBe(true);
    } finally {other.close();}
  });
});
