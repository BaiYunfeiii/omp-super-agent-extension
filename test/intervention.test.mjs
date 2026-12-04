import {test,expect,afterEach} from "bun:test";
import {mkdtempSync,mkdirSync,rmSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,dirname,basename} from "node:path";
import {openStore} from "../src/store.mjs";
import {format,parse} from "../src/commands.mjs";

const cleanup=[];
afterEach(()=>{for(const close of cleanup.splice(0)) close();});
function fixture() {
  const root=mkdtempSync(join(tmpdir(),"osa-intervene-")),dir=join(root,"work");
  mkdirSync(dir);
  const api=openStore(join(root,"state"));
  cleanup.push(()=>{
    api.close();
    if(dirname(root)===tmpdir() && basename(root).startsWith("osa-intervene-"))
      rmSync(root,{recursive:true,force:true,maxRetries:8,retryDelay:120});
  });
  api.run("project",{name:"music",root:dir});
  const {id}=api.run("create",{project:"music",goal:"预览"});
  const user=(op,p={})=>api.run(op,{id,...p});
  user("grant",{path:"layout.txt"});
  const launcher={kind:"launcher",pid:process.pid};
  const {token}=api.run("reserve",{id},launcher);
  const actor={token,launcher:process.pid,pid:process.pid,sid:"fixture",file:join(root,"session"),cwd:dir};
  api.run("bind",{id},{...actor,kind:"launch-child"});
  const w=(op,p={})=>api.run(op,{id,...p},{...actor,kind:"worker"});
  const exit=()=>api.run("exit",{id,clean:true},{...launcher,token});
  const write=()=>w("write",{path:"layout.txt",content:"sample"});
  return {dir,user,w,exit,write};
}

test("record a specific candidate, never apply a replaced one, require the latest hold to resume",()=>{
  const {user,w,write}=fixture();
  const question=w("ask",{text:"A 或 B？"}).question.id;
  user("propose",{text:"A"});
  user("propose",{text:"B"});
  const stale=user("hold-confirm",{question:question+".1"});
  expect(stale.decisions).toHaveLength(0);
  expect(stale.hold.outcome).toBe("stale");
  const held=user("hold-confirm",{question:question+".2"});
  expect(held.decisions[0].text).toBe("B");
  expect(held.question).toBeNull();
  expect(held.pending).toHaveLength(0);
  expect(format(held)).toContain("/osa resume T1 "+held.hold.id);
  expect(()=>user("run")).toThrow();
  expect(()=>user("resume",{hold:stale.hold.id})).toThrow();
  expect(write).toThrow();
  expect(()=>user("report",{summary:"结果",checks:"检查"})).toThrow();
  expect(w("claim")).toBeNull();
  const released=user("resume",{hold:held.hold.id});
  expect(released.pending).toHaveLength(1);
  expect(()=>user("resume",{hold:held.hold.id})).toThrow();
  expect(w("claim").decisions.at(-1).text).toBe("B");
  expect(w("claim")).toBeNull();
});

test("the original contradictory answer now pauses without guessing a choice",()=>{
  const {user,w}=fixture();
  const question=w("ask",{text:"Which?"}).question.id;
  for(const text of ["Wait. Do not implement yet.","选 A，但先别做","先不要实施，等我确认","暂停","请暂停一下","选A，暂停实施"]) {
    const current=user("show").question.id;
    const t=user("answer",{question:current,text});
    expect(t.question.id).toBe(current);
    expect(t.decisions).toHaveLength(0);
    expect(t.pending).toHaveLength(0);
    expect(t.hold.reason).toContain(text);
    user("resume",{hold:t.hold.id});
  }
  const fresh=user("show").question.id;
  expect(fresh).not.toBe(question);
  expect(user("answer",{question:fresh,text:"保留暂停按钮"}).pending).toHaveLength(1);
});

test("pause wins during execution and reconciliation cannot lift it or replay the turn",()=>{
  const {user,w,exit}=fixture();
  user("run");const active=w("claim");
  const held=user("pause",{text:"等我确认"});
  expect(held.phase).toBe("check");
  expect(()=>user("resume",{hold:held.hold.id})).toThrow();
  exit();
  const p={rev:user("show").rev,action:active.action,evidence:"已检查现场"};
  expect(()=>user("reconcile",{...p,result:"retry"})).toThrow();
  const paused=user("reconcile",{...p,result:"done"});
  expect(paused.hold.id).toBe(held.hold.id);
  expect(paused.phase).toBe("paused");
  user("stop");
  const reopened=user("reopen");
  expect(reopened.hold.id).not.toBe(held.hold.id);
  expect(()=>user("run")).toThrow();
  expect(()=>user("resume",{hold:held.hold.id})).toThrow();
  expect(user("resume",{hold:reopened.hold.id}).writable).toBe(false);
});

test("new feedback invalidates a technical reassessment before or after claim",()=>{
  for(const claimed of [false,true]) {
    const {user,w,write,dir}=fixture();
    const block=w("block",{text:"缺少宽度"}).block.id;
    user("clue",{block,text:"320"});
    if(claimed) w("claim");
    user("feedback",{text:"原尺寸有误"});
    expect(()=>w("unblock",{text:"按 320"})).toThrow();
    expect(write).toThrow();
    expect(existsSync(join(dir,"layout.txt"))).toBe(false);
    expect(user("show").phase).toBe(claimed?"check":"paused");
    expect(()=>user("clue",{block,text:"旧线索"})).toThrow();
  }
});

test("clues, permissions and status messages do not lift an independent human hold",()=>{
  const {user,w,write}=fixture();
  const block=w("block",{text:"缺少宽度"}).block.id;
  const held=user("pause",{text:"等待设计评审"});
  user("feedback",{text:"进度怎样？"});
  user("restrict");
  user("grant",{path:"layout.txt"});
  expect(()=>user("clue",{block,text:"320"})).toThrow();
  expect(user("resume",{hold:held.hold.id}).pending).toHaveLength(0);
  user("clue",{block,text:"320"});w("claim");
  expect(write).toThrow();
  expect(()=>w("unblock",{text:""})).toThrow();
  w("unblock",{text:"已核对基线"});
  expect(write().path).toBe("layout.txt");
});

test("commands preserve the explicit hold and clue identifiers and the original text",()=>{
  expect(parse("hold-answer T1 Q2 A  先等待")).toEqual(["hold-answer",{id:"T1",question:"Q2",text:"A  先等待"}]);
  expect(parse("resume T1 H3")[1].hold).toBe("H3");
  expect(parse("clue T1 B4 320")[1].block).toBe("B4");
});

test("fixed-arity confirmations reject discarded trailing text in commands and JSON",()=>{
  const {user,w}=fixture();
  const q=w("ask",{text:"布局？"}).question.id;
  user("propose",{text:"A"});
  expect(()=>parse("confirm T1 "+q+".1 但先等我确认")).toThrow();
  expect(()=>user("confirm",{question:q+".1",text:"先等我确认"})).toThrow();
  const {hold}=user("pause");
  expect(()=>parse("resume T1 "+hold.id+" 先别继续")).toThrow();
  expect(()=>user("resume",{hold:hold.id,text:"先别继续"})).toThrow();
  expect(user("show").hold.id).toBe(hold.id);
});

test("two releases before claim retain the restrictions accompanying both waits",()=>{
  const {user,w}=fixture();
  for(const text of ["不要修改导航","保留底栏"]) {
    const {hold}=user("pause",{text});
    user("resume",{hold:hold.id});
  }
  expect(w("claim").lastRelease.notes.map(n=>n.reason)).toEqual(["不要修改导航","保留底栏"]);
});

test("a conservative pause preserves mixed feedback for reassessment after release",()=>{
  const {user,w}=fixture();
  const note="不要修改导航，颜色改为蓝色";
  const t=user("feedback",{text:note});
  expect(t.hold).toBeTruthy();
  expect(t.feedback[0].text).toBe(note);
  expect(w("claim")).toBeNull();
  user("resume",{hold:t.hold.id});
  const job=w("claim");
  expect(job.feedback[0].text).toBe(note);
  expect(job.lastRelease.notes[0].reason).toBe(note);
});
