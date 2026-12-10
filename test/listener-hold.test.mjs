import {afterEach,beforeEach,expect,test} from "bun:test";
import {mkdtempSync,mkdirSync,realpathSync,rmSync} from "node:fs";
import {basename,dirname,join} from "node:path";
import {tmpdir} from "node:os";
import {openStore} from "../src/store.mjs";

const parent=realpathSync(tmpdir()),project="music";
const thread={source:"im",space:"room",thread:"layout"};
const channel={routerId:"direct",source:"im",project,spaces:["room"],actors:["me"],send:true};
let root,dir,api,id;
const run=(op,p={})=>api.run(op,{id,...p});
const listen=(op,p)=>api.run("listener."+op,p);
const send=(eventId,data)=>listen("ingest",{version:1,...thread,eventId,actor:{kind:"person",id:"me"},...data});
const ask=()=>run("ask",{text:"全屏还是侧栏？"}).question.id;
function create() {
  const ticket=api.run("create",{project,goal:"布局",dir:"."});
  listen("bind",{...thread,id:ticket.id,origin:true});
  return ticket.id;
}
beforeEach(()=>{
  root=mkdtempSync(join(parent,"osa-hold-listener-"));
  dir=join(root,"project");
  mkdirSync(dir);
  api=openStore(join(root,"state"));
  api.run("project",{name:project,root:dir});
  const p={scope:"project",project,patch:{wake:"explicit",reply:"origin"}};
  api.run("policy.apply",{...p,expectedVersion:api.run("policy.preview",p).version});
  listen("register",channel);
  id=create();
  run("grant",{path:"layout.txt"});
  run("run");
});
afterEach(()=>{
  api.close();
  if(dirname(root)===parent && basename(root).startsWith("osa-hold-listener-"))
    rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
});

test("B011 answer + hold records one decision without wake, even after restart and replay",()=>{
  const question=ask(),event={kind:"answer",hold:true,question,text:"选 A，但先等我确认"};
  const first=send("choice",event);
  expect(first.status).toBe("held");
  expect(first.wakeCandidate).toBeUndefined();
  api.close();
  api=openStore(join(root,"state"));
  expect(send("choice",event)).toMatchObject({duplicate:true,receiptId:first.receiptId,hold:first.hold});
  expect(()=>send("choice",{...event,hold:false})).toThrow("冲突");
  const t=run("show");
  expect(t.hold.id).toBe(first.hold);
  expect(t.decisions).toHaveLength(1);
  expect(t.decisions[0]).toMatchObject({question,text:event.text,actor:"me",source:"im"});
  expect(t.question).toBeNull();
  expect(t.pending).toHaveLength(0);
  expect(t.writable).toBe(true);
  expect(listen("pull",{source:"im"}).messages).toEqual([]);
  expect(send("info",{kind:"feedback",text:"进度如何？"}).wakeCandidate).toBeUndefined();
  expect(run("show").pending).toHaveLength(0);
  expect(()=>send("resume",{kind:"resume",text:"继续"})).toThrow();
  expect(run("resume",{hold:first.hold}).pending).toHaveLength(1);
});

test("a late choice cannot replace the winner but still freezes queued work and retracts writes",()=>{
  const question=ask();
  expect(send("first",{kind:"answer",question,text:"A"}).wakeCandidate).toBe(id);
  expect(run("show").pending).toHaveLength(1);
  const result=send("late",{kind:"answer",hold:true,restrict:true,question,text:"选 B，先停下并撤销修改"});
  expect(result).toMatchObject({status:"stale",restricted:true});
  expect(result.wakeCandidate).toBeUndefined();
  const t=run("show");
  expect(t.hold.id).toBe(result.hold);
  expect(t.pending).toHaveLength(0);
  expect(t.writable).toBe(false);
  expect(t.decisions).toHaveLength(1);
  expect(t.decisions[0].text).toBe("A");
});

test("a late hold does not answer a replacement question or reopen the previous choice",()=>{
  const old=ask();
  send("first",{kind:"answer",question:old,text:"A"});
  const current=ask();
  const late=send("late",{kind:"answer",question:old,text:"改 B，等我确认",hold:true});
  expect(late.status).toBe("stale");
  expect(run("show").question.id).toBe(current);
  expect(run("show").decisions.map(d=>d.text)).toEqual(["A"]);
  expect(listen("pull",{source:"im"}).messages).toEqual([]);
  const resumed=run("resume",{hold:late.hold});
  expect(resumed.question.id).not.toBe(current);
  expect(send("late",{kind:"answer",question:old,text:"改 B，等我确认",hold:true}).duplicate).toBe(true);
  expect(run("show").hold).toBeFalsy();
});

test("pause keeps the question, retracts its notice and cannot be released by an outside answer",()=>{
  const question=ask();
  const paused=send("stop",{kind:"pause",text:"等我验完预览"});
  expect(paused.status).toBe("paused");
  expect(paused.wakeCandidate).toBeUndefined();
  expect(run("show").question.id).toBe(question);
  expect(listen("pull",{source:"im"}).messages).toEqual([]);
  const old={kind:"answer",question,text:"现在继续"};
  expect(send("outside",old).status).toBe("blocked");
  expect(run("show").hold.id).toBe(paused.hold);
  const resumed=run("resume",{hold:paused.hold});
  expect(resumed.question.id).not.toBe(question);
  expect(send("old",old).status).toBe("stale");
  expect(listen("pull",{source:"im"}).messages[0].question).toBe(resumed.question.id);
});

test("ambiguous holds await local targeting, preserve the actual sender and recheck the connection",()=>{
  const question=ask(),other=create(),choice={kind:"answer",question,hold:true,text:"A"};
  const note=send("unclear",choice);
  expect(note.status).toBe("clarify");
  expect(run("show").hold).toBeFalsy();
  expect(()=>listen("resolve",{receiptId:note.receiptId,create:true,text:"另开"})).toThrow();
  const got=listen("resolve",{receiptId:note.receiptId,id,text:"关联原单"});
  expect(got.status).toBe("held");
  expect(got.wakeCandidate).toBeUndefined();
  expect(run("show").decisions[0]).toMatchObject({text:"A",actor:"me",source:"im"});
  expect(run("show",{id:other}).hold).toBeFalsy();
  const pending=send("again",{kind:"pause",id,clarify:true});
  expect(()=>listen("resolve",{receiptId:pending.receiptId,id:other,text:"改投"})).toThrow();
  listen("register",{...channel,actors:["other"]});
  expect(()=>listen("resolve",{receiptId:pending.receiptId,id,text:"确认"})).toThrow();
});

test("reject untrusted or malformed controls and never infer permission from text",()=>{
  const question=ask(),event={kind:"answer",question,text:"暂停",hold:true};
  for(const kind of ["bot","system"]) {
    expect(send(kind,{...event,actor:{kind,id:"me"}}).status).toBe("unauthorized");
  }
  expect(send("guest",{kind:"pause",actor:{kind:"person",id:"guest"}}).status).toBe("unauthorized");
  expect(()=>send("bad",{...event,hold:"yes"})).toThrow();
  expect(()=>send("bad",{kind:"clue",text:"线索"})).toThrow();
  expect(()=>send("bad",{kind:"feedback",hold:true,text:"停"})).toThrow();
  expect(run("show").hold).toBeFalsy();
  expect(run("show").question.id).toBe(question);
});

test("clarification cannot discard an explicit wait while creating or attaching",()=>{
  const fresh=send("create",{kind:"request",text:"等我确认，不要实施",thread:"new"});
  const created=listen("resolve",{receiptId:fresh.receiptId,create:true,text:"单独建单，先不要做"});
  expect(created.status).toBe("paused");
  expect(run("show",{id:created.id}).pending).toHaveLength(0);
  const question=ask();
  const event=send("choice",{kind:"answer",question,text:"A",clarify:true});
  const result=listen("resolve",{receiptId:event.receiptId,id,text:"先等我确认，不要实施"});
  expect(result.status).toBe("paused");
  expect(run("show").hold.id).toBe(result.hold);
  expect(run("show").pending).toHaveLength(0);
});

test("long pause and restriction commit together without length expansion",()=>{
  const text="先别做，"+"x".repeat(15996);
  expect(send("long",{kind:"pause",text,restrict:true}).status).toBe("paused");
  expect(run("show").writable).toBe(false);
  expect(run("show").pending).toHaveLength(0);
});

test("restriction can also carry a wait, and local clarification survives a held follow-up",()=>{
  const question=ask();
  const result=send("restricted",{kind:"restrict",text:"暂停，等我确认"});
  expect(result.status).toBe("paused");
  expect(run("show").writable).toBe(false);
  expect(send("answer",{kind:"answer",question,text:"A"}).status).toBe("blocked");
  const receipt=send("note",{kind:"feedback",text:"先等我确认",clarify:true});
  listen("resolve",{receiptId:receipt.receiptId,id,text:"只允许改颜色"});
  expect(run("show").clarifications.at(-1).note).toBe("只允许改颜色");
  expect(run("show").pending).toHaveLength(0);
});

test("only matching human clues can queue reevaluation; human hold wins over clues",()=>{
  const launch={kind:"launcher",pid:process.pid};
  const {token}=api.run("reserve",{id},launch);
  const actor={kind:"worker",token,launcher:process.pid,pid:process.pid,sid:"fixture",cwd:dir,file:join(root,"session")};
  api.run("bind",{id},{...actor,kind:"launch-child"});
  api.run("claim",{id},actor);
  const block=api.run("block",{id,text:"缺少设备信息"},actor).block.id;
  const clue={kind:"clue",block,text:"型号 X"};
  expect(send("bot",{...clue,actor:{kind:"bot",id:"me"}}).status).toBe("unauthorized");
  expect(send("old",{...clue,block:"B99999"}).status).toBe("blocked");
  expect(run("show").pending).toHaveLength(0);
  const accepted=send("new",clue);
  expect(accepted.status).toBe("clue");
  expect(accepted.wakeCandidate).toBeUndefined();
  expect(send("new",clue).duplicate).toBe(true);
  expect(run("show").pending).toHaveLength(1);
  api.run("claim",{id},actor);
  const question=api.run("ask",{id,text:"还需哪个设备？"},actor).question.id;
  const answer=send("model",{kind:"answer",question,text:"设备 Y"});
  expect(answer.status).toBe("answered");
  expect(answer.wakeCandidate).toBeUndefined();
  expect(run("show").pending).toHaveLength(0);
  const hold=send("pause",{kind:"pause"}).hold;
  expect(send("extra",clue).status).toBe("blocked");
  expect(run("show").hold.id).toBe(hold);
  expect(run("show").pending).toHaveLength(0);
});
