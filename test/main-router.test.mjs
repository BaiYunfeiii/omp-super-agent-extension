import {expect,test} from "bun:test";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {openStore} from "../src/store.mjs";
import {createRouter} from "../src/routers.mjs";
import {mainRouterId} from "../src/main-router.mjs";
import {newRouter,sessionAction,sessionList} from "../src/sessions.mjs";

async function fixture(check) {
  const home=mkdtempSync(join(tmpdir(),"osa-main-"));
  const store=openStore(home),other=openStore(home);
  try {
    store.run("project",{name:"music",root:home});
    await check(store,other);
  } finally {
    store.close();other.close();
    rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

test("one stable main Router is shared across connections, independent of display name or last selection",()=>fixture(async(store,other)=>{
  const id=mainRouterId(store);
  expect(mainRouterId(other)).toBe(id);
  expect(sessionList(store).sessions.filter(r=>r.role==="router")).toHaveLength(1);
  await sessionAction(store,id,{action:"rename",name:"日常"});
  const scoped=newRouter(store,{name:"主 Router",project:"music"}).id;
  expect(sessionList(other)).toMatchObject({mainRouterId:id,lastRouterId:scoped});
  await expect(sessionAction(store,scoped,{action:"makeMain"})).rejects.toThrow();
  await expect(sessionAction(store,id,{action:"archive",value:true})).rejects.toThrow();
  const next=newRouter(store,{name:"长期协调",project:""}).id;
  await sessionAction(store,next,{action:"archive",value:true});
  await expect(sessionAction(store,next,{action:"makeMain"})).rejects.toThrow();
  await sessionAction(store,next,{action:"archive",value:false});
  await sessionAction(store,next,{action:"makeMain"});
  expect(mainRouterId(other)).toBe(next);
  await sessionAction(store,id,{action:"archive",value:true});
  expect(mainRouterId(other)).toBe(next);
}));

test("upgrade adopts a unique visible all-project main Router without changing its history",()=>fixture((store,other)=>{
  const prior=createRouter(store,{name:"旧名称",project:""}).id;
  store.db.query("INSERT INTO session_labels(id,name) VALUES (?,?)").run(prior,"主 Router");
  createRouter(store,{name:"主 Router",project:"music"});
  const hidden=createRouter(store,{name:"主 Router",project:""}).id;
  store.db.query("INSERT INTO session_labels(id,archived) VALUES (?,1)").run(hidden);
  expect(mainRouterId(other)).toBe(prior);
  expect(sessionList(store).sessions).toHaveLength(3);
}));

test("ambiguous legacy names create an independent main Router",()=>fixture(store=>{
  const ids=[1,2].map(()=>createRouter(store,{name:"主 Router",project:""}).id);
  expect(ids).not.toContain(mainRouterId(store));
  expect(sessionList(store).sessions).toHaveLength(3);
}));
