import {test,expect,afterEach} from "bun:test";
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from "node:fs";
import {join,dirname,basename} from "node:path";
import {tmpdir} from "node:os";
import {openStore} from "../src/store.mjs";

const roots=[];
afterEach(()=>{
  for(const {home,db} of roots.splice(0)) {
    db.close();
    if(dirname(home)===tmpdir() && basename(home).startsWith("osa-test-"))
      rmSync(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  }
});
function fixture(){
  const home=mkdtempSync(join(tmpdir(),"osa-test-")),db=openStore(join(home,"data"));
  roots.push({home,db});
  for(const name of ["a","b"]) {
    mkdirSync(join(home,name));
    db.run("project",{name,root:join(home,name)});
  }
  return {home,db,run:db.run};
}
const launch={kind:"launcher",pid:process.pid};
function bind(run,id,token,file,sid) {
  const a={token,sid,file,cwd:run("show",{id}).dir,pid:process.pid,launcher:process.pid};
  run("bind",{id},{...a,kind:"launch-child"});
  return {...a,kind:"worker"};
}
test("same-title tickets retain distinct projects, sessions and decisions across Router connections",()=>{
  const {home,db,run}=fixture();
  const [a,b]=["a","b"].map(project=>run("create",{project,goal:"调研"}));
  const actors=[a,b].map(({id})=>bind(run,id,run("reserve",{id},launch).token,join(home,id),id+"-session"));
  expect(()=>run("show",{id:b.id},actors[0])).toThrow();
  const router=openStore(db.home);
  try {
    expect(router.run("list").map(t=>[t.project,t.session.id])).toEqual([["b","T2-session"],["a","T1-session"]]);
    expect(()=>router.run("reserve",{id:a.id},launch)).toThrow();
    router.run("stop",{id:a.id});
    expect(()=>run("pulse",{id:a.id},actors[0])).toThrow();
    expect(run("pulse",{id:b.id},actors[1]).phase).toBe("working");
  } finally {router.close();}
});
test("overlapping roots exclude a second worker through stop and unknown exit",()=>{
  const {home,run}=fixture();
  mkdirSync(join(home,"a","child"));
  const a=run("create",{project:"a",goal:"root"});
  const b=run("create",{project:"a",dir:"child",goal:"nested"});
  const {token}=run("reserve",a,launch);
  run("stop",a);
  expect(()=>run("reserve",b,launch)).toThrow();
  run("exit",{id:a.id,clean:false},{...launch,token});
  expect(run("show",a).presence).toBe("unknown");
  expect(()=>run("reserve",b,launch)).toThrow();
});
test("resume requires original history, known free lease and exact identity",()=>{
  const {home,run}=fixture();
  const t=run("create",{project:"a",goal:"原始请求"}),file=join(home,"session");
  const {token}=run("reserve",t,launch);
  bind(run,t.id,token,file,"original");
  run("exit",{id:t.id,clean:true},{...launch,token});
  const resume={...launch,expected:"original",lease:"free"};
  expect(()=>run("reserve",t,resume)).toThrow();
  expect(run("show",t).goal).toBe("原始请求");
  writeFileSync(file,JSON.stringify({type:"session",id:"original",cwd:t.dir})+'\n{"type":"message","message":{"role":"user"}}\n');
  expect(()=>run("reserve",t,{...resume,lease:"unknown"})).toThrow();
  const second=run("reserve",t,resume);
  expect(()=>bind(run,t.id,second.token,file,"fork")).toThrow();
  expect(()=>run("exit",{id:t.id,clean:true},{...launch,token})).toThrow();
  expect(run("show",t).session.id).toBe("original");
});
test("project registration is stable and cannot direct a ticket outside its root",()=>{
  const {home,run}=fixture();
  expect(()=>run("project",{name:"a",root:join(home,"b")})).toThrow();
  expect(()=>run("create",{project:"a",goal:"outside",dir:"../b"})).toThrow();
});
