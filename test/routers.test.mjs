import {expect,test} from "bun:test";
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openStore} from "../src/store.mjs";
import {bindRouter,createRouter,exitRouter,pulseRouter,reserveRouter,routerAction,routerMessages,routerOperation,routers} from "../src/routers.mjs";

async function fixture(run) {
  const root=mkdtempSync(join(tmpdir(),"osa-router-")),store=openStore(join(root,"state"));
  try {
    for(const name of ["one","two"]) {
      mkdirSync(join(root,name));
      store.run("project",{name,root:join(root,name)});
    }
    const {id}=createRouter(store,{name:"Planning",project:"one"});
    const reserve=(args={})=>reserveRouter(store,id,{sid:null,previous:"",pipe:"fixture",secret:"private-key",
      launcher:process.pid,lease:"free",...args});
    const {token,runId}=reserve();
    const file=join(root,"history.jsonl");
    writeFileSync(file,JSON.stringify({type:"session",id:"original",cwd:store.home})+"\n");
    const a={token,sid:"original",pid:process.pid,launcher:process.pid,file,cwd:store.home};
    bindRouter(store,id,a);
    const route=(op,p={})=>routerOperation(store,id,a,op,p,{kind:"local",actor:"router",source:"model"});
    await run({store,id,reserve,token,runId,a,route});
  } finally {
    store.close();
    rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}
test("managed Router scopes projects and atomically links an idempotent delegation",()=>fixture(({store,route,id,token})=>{
  const other=store.run("create",{project:"two",goal:"private"});
  expect(route("projects").map(p=>p.name)).toEqual(["one"]);
  expect(()=>route("show",{id:other.id})).toThrow();
  expect(()=>route("pause",{id:other.id})).toThrow();
  expect(()=>route("create",{project:"two",goal:"wrong"})).toThrow();
  expect(()=>route("project.settings",{name:"two"})).toThrow();
  const request={project:"one",goals:["research"],requestId:"stable",request:"research"};
  expect(()=>route("delegate",{...request,project:"two"})).toThrow();
  const {ids}=route("delegate",request);
  expect(route("delegate",request).ids).toEqual(ids);
  expect(()=>route("delegate",{...request,goals:["other"]})).toThrow();
  expect(route("list").map(t=>t.id)).toEqual(ids);
  expect(routers(store)[0]).toMatchObject({id,tickets:ids,presence:"online"});
  expect(JSON.stringify(routers(store))).not.toContain(token);
  expect(JSON.stringify(routers(store))).not.toContain("private-key");
  store.db.query("UPDATE router_runs SET launcher=2000000000").run();
  expect(()=>route("delegate",{...request,requestId:"late"})).toThrow();
}));
test("Router restart fences old runs and verifies the persisted OMP identity",()=>fixture(async({store,id,reserve,token,runId,a,route})=>{
  const restart={action:"restart",runId};
  expect(()=>reserve()).toThrow();
  await expect(routerAction(store,id,{...restart,runId:"old"})).rejects.toThrow();
  pulseRouter(store,id,a,true);
  await expect(routerAction(store,id,restart)).rejects.toThrow();
  pulseRouter(store,id,a,false);
  await routerAction(store,id,restart);
  expect(pulseRouter(store,id,a,false)).toBe("stopping");
  expect(()=>route("create",{project:"one",goal:"late"})).toThrow();
  expect(exitRouter(store,id,token,true)).toBe(true);
  const resumed={sid:a.sid,previous:runId};
  expect(()=>reserve({...resumed,lease:"unknown"})).toThrow();
  expect(()=>reserve({...resumed,previous:"old"})).toThrow();
  const next=reserve(resumed);
  expect(()=>exitRouter(store,id,token,true)).toThrow();
  expect(()=>bindRouter(store,id,{...a,token:next.token,sid:"wrong"})).toThrow();
  bindRouter(store,id,{...a,token:next.token});
  expect(()=>pulseRouter(store,id,a,false)).toThrow();
  expect(routers(store)[0].runs).toHaveLength(2);
  exitRouter(store,id,next.token,true);
  writeFileSync(a.file,'{"type":"session","id":"wrong"}');
  expect(()=>routerMessages(store,id)).toThrow();
  expect(()=>reserve({...resumed,previous:next.runId})).toThrow();
}));
test("abnormal Router exits keep ownership until both PIDs and the lease are clear",()=>fixture(async({store,id,token,runId})=>{
  exitRouter(store,id,token,false);
  expect(routers(store)[0].presence).toBe("unknown");
  const release={action:"release",runId,evidence:"fixture stopped"};
  const command=[process.execPath,"-e",'console.log(JSON.stringify({held:[],unknown:[]}))',"--"];
  await expect(routerAction(store,id,release,{command})).rejects.toThrow();
  store.db.query("UPDATE router_runs SET launcher=2000000000,pid=2000000001").run();
  await expect(routerAction(store,id,release,{command:[process.execPath,"-e","process.exit(1)","--"]})).rejects.toThrow();
  await routerAction(store,id,release,{command});
  expect(routers(store)[0].presence).toBe("offline");
  expect(store.db.query("SELECT secret,token,evidence FROM router_runs").get()).toEqual({secret:null,token:null,evidence:release.evidence});
}));
