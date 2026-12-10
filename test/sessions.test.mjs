import {expect,test} from "bun:test";
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openStore} from "../src/store.mjs";
import {newRouter,sessionAction,sessionDetail,sessionList} from "../src/sessions.mjs";

async function fixture(fn) {
  const root=mkdtempSync(join(tmpdir(),"osa-sessions-")),project=join(root,"project");
  mkdirSync(project);
  const store=openStore(join(root,"state"));
  try {
    store.run("project",{name:"p",root:project});
    const {id}=store.run("create",{project:"p",goal:"Original goal"});
    await fn({store,id,project,file:join(root,"history.jsonl")});
  } finally {
    store.close();
    rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

test("session organization never edits tickets, opens a terminal or exposes private state",()=>fixture(async({store,id})=>{
  const router=newRouter(store,{name:"Planning",project:"p"});
  const before=store.get(id);
  await sessionAction(store,id,{action:"rename",name:"Readable name"});
  await sessionAction(store,id,{action:"archive",value:true});
  await sessionAction(store,router.id,{action:"favorite",value:true});
  const {sessions,lastRouterId}=sessionList(store);
  expect(lastRouterId).toBe(router.id);
  expect(sessions.find(s=>s.id===id)).toMatchObject({archived:true,name:"Readable name",runs:[]});
  expect(sessionDetail(store,router.id)).toMatchObject({favorite:true,presence:"offline",messages:[]});
  expect(store.get(id)).toEqual(before);
  await expect(sessionAction(store,id,{action:"archive",value:"false"})).rejects.toThrow();
  await expect(sessionAction(store,id,{action:"exit",pid:1})).rejects.toThrow();
  expect(()=>sessionDetail(store,id,"-1")).toThrow();
}));

test("only the current idle Worker accepts a single exit request and its history survives",()=>fixture(async({store,id,project,file})=>{
  const launcher={kind:"launcher",pid:process.pid};
  const {token}=store.run("reserve",{id},launcher);
  const binding={token,launcher:process.pid,pid:process.pid,sid:"fixture",cwd:project,file};
  writeFileSync(file,JSON.stringify({type:"session",id:"fixture",cwd:project})+"\n"+
    Array.from({length:45},(_,i)=>JSON.stringify({type:"message",message:{role:"user",content:String(i)}})).join("\n"));
  store.run("bind",{id},{...binding,kind:"launch-child"});
  const pulse=busy=>store.run("pulse",{id,busy,model:"test/model"},{...binding,kind:"worker"});
  pulse(true);
  const row=sessionDetail(store,id);
  expect(JSON.stringify(row)).not.toContain(token);
  expect(row).toMatchObject({mode:"native",model:"test/model",busy:true});
  expect(row.messages).toHaveLength(40);
  expect(sessionDetail(store,id,row.nextMessages).messages).toHaveLength(5);
  const control={action:"exit",runId:row.runId,rev:row.rev};
  await expect(sessionAction(store,id,control)).rejects.toThrow();
  pulse(false);
  await expect(sessionAction(store,id,{...control,runId:"old"})).rejects.toThrow();
  await expect(sessionAction(store,id,{...control,rev:0})).rejects.toThrow();
  await sessionAction(store,id,control);
  await expect(sessionAction(store,id,{...control,action:"restart"})).rejects.toThrow();
  expect(pulse(false).exitRequested).toBe(true);
  store.run("exit",{id,clean:true},{...launcher,token});
  const offline=sessionDetail(store,id);
  expect(offline.runId).toBeNull();
  expect(offline.runs[0]).toMatchObject({runId:row.runId,status:"exited",pid:process.pid,sid:"fixture"});
  expect(offline.runs[0].ended).toBeTruthy();
  writeFileSync(file,JSON.stringify({type:"session",id:"another",cwd:project})+"\n"+
    JSON.stringify({type:"message",message:{role:"user",content:"private"}}));
  expect(sessionDetail(store,id).messages).toEqual([]);
  expect(sessionDetail(store,id).historyError).toBeTruthy();
  expect(store.db.query("SELECT * FROM worker_runtime").all()).toEqual([]);
}));
