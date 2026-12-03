import {test,expect} from "bun:test";
import {mkdtempSync,mkdirSync,existsSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,dirname,basename} from "node:path";
import {openStore} from "../src/store.mjs";

function exercise(fn) {
  const root=mkdtempSync(join(tmpdir(),"osa-m2-"));
  const dir=join(root,"work");mkdirSync(dir);
  const api=openStore(join(root,"state"));
  const other=openStore(api.home);
  try {
    const {run}=api;
    run("project",{name:"demo",root:dir});
    const t=run("create",{project:"demo",goal:"先看预览",dir:"."});
    const id=t.id;
    const launcher={kind:"launcher",pid:process.pid};
    const {token}=run("reserve",{id},launcher);
    const worker={kind:"worker",token,launcher:process.pid,pid:process.pid,sid:"synthetic",cwd:dir,file:join(root,"session")};
    run("bind",{id},{...worker,kind:"launch-child"});
    const user=(op,args={})=>other.run(op,{id,...args});
    const w=(op,args={})=>run(op,{id,...args},worker);
    fn({api,dir,worker,user,w});
  } finally {
    api.close();other.close();
    if(dirname(root)===tmpdir() && basename(root).startsWith("osa-m2-"))
      rmSync(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  }
}

test("P3/S6 candidate replacement, explicit answer, feedback and one wake",()=>exercise(({user,w})=>{
  user("grant",{path:"layout.txt"});
  user("run");expect(w("claim").goal).toContain("预览");
  const q=w("ask",{text:"布局？"}).question.id;
  user("feedback",{text:"先看看"});
  expect(w("claim")).toBeNull();
  user("propose",{text:"甲"});user("propose",{text:"乙"});
  expect(()=>user("confirm",{question:q+".1"})).toThrow();
  expect(()=>w("write",{path:"layout.txt",content:"early"})).toThrow();
  user("confirm",{question:q+".2"});
  expect(()=>user("answer",{question:q,text:"重复"})).toThrow();
  const job=w("claim");
  expect(job.decisions[0].text).toBe("乙");
  expect(job.feedback[0].text).toBe("先看看");
  expect(w("claim")).toBeNull();
}));

test("S3 grant one file, reject undeclared paths and revoke during a turn",()=>exercise(({user,w,dir})=>{
  expect(()=>user("grant",{path:"../escape"})).toThrow();
  expect(()=>user("grant",{path:".git/config"})).toThrow();
  user("grant",{path:"layout.txt"});user("run");w("claim");
  expect(()=>w("write",{path:"other.txt",content:"unapproved"})).toThrow();
  expect(existsSync(join(dir,"other.txt"))).toBe(false);
  w("write",{path:"layout.txt",content:"first"});
  user("restrict");
  expect(()=>w("write",{path:"layout.txt",content:"late"})).toThrow();
  expect(readFileSync(join(dir,"layout.txt"),"utf8")).toBe("first");
  expect(user("show").phase).toBe("check");
}));

test("revoking before claim cancels an old wake, regrant does not resurrect it",()=>exercise(({user,w})=>{
  user("grant",{path:"file.txt"});
  const q=w("ask",{text:"继续？"}).question.id;
  user("answer",{question:q,text:"可以"});
  user("restrict");user("grant",{path:"file.txt"});
  expect(w("claim")).toBeNull();
  expect(user("show").decisions).toHaveLength(1);
  user("run");expect(w("claim").files).toEqual(["file.txt"]);
}));

test("old assignment cannot write, stopped ticket cannot resume by feedback",()=>exercise(({user,w,worker,api})=>{
  user("grant",{path:"file.txt"});
  expect(()=>api.run("write",{id:"T1",path:"file.txt",content:"late"},{...worker,token:"old"})).toThrow();
  user("stop");
  expect(()=>user("feedback",{text:"在吗"})).toThrow();
  expect(()=>w("claim")).toThrow();
}));
