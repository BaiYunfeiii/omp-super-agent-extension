import { afterEach,beforeEach,expect,test } from "bun:test";
import { Database } from "bun:sqlite";
import { initPolicy,policyCommand,resolvePolicy } from "../src/policy.mjs";
import { initListener,listenerCommand,onTicketChange } from "../src/listener.mjs";

// Exercise the actual message tables, policy and transactions. The tiny fake models
// just the ticket side of the contract. No platform, model or desktop is contacted.
let db,api;
const source="im", project="orders", user=process.env.OSA_USER || "default";
const reg={routerId:"direct",source,project,spaces:["group","private"],actors:["me"],send:true,
  autoRules:[{type:"ci.failed",actor:"build",actorKind:"bot",contains:"main"}]};
const event={version:1,source,space:"group",thread:"42",eventId:"1",kind:"request",
  actor:{kind:"person",id:"me"},text:"调查订单取消"};
const call=(op,p={})=>db.transaction(()=>listenerCommand(api,"listener."+op,p)).immediate();
const ingest=patch=>call("ingest",{...event,...patch});
const list=()=>call("outbox",{source});
const pull=()=>call("pull",{source}).messages;
const ack=(m,status,extra={})=>call("settle",{source,operationId:m.operationId,claim:m.claim,status,...extra});
function policy(patch) {
  const p={scope:"project",project,user,patch};
  policyCommand(db,"policy.apply",{...p,expectedVersion:policyCommand(db,"policy.preview",p).version});
  for(const t of api.all()) onTicketChange(api,t,"policy");
}
function save(t,action) {
  db.query("INSERT OR REPLACE INTO tickets VALUES (?,?)").run(t.id,JSON.stringify(t));
  onTicketChange(api,t,action);
}
function ask(id,q="Q1") {
  save({...api.get(id),phase:"waiting",question:{id:q,text:"PRIVATE question"}},"ask");
}
beforeEach(()=>{
  db=new Database(":memory:",{strict:true});
  db.exec(`CREATE TABLE projects(name TEXT PRIMARY KEY); INSERT INTO projects VALUES ('orders');
    CREATE TABLE tickets(id TEXT PRIMARY KEY,data TEXT NOT NULL);`);
  initPolicy(db);
  initListener(db);
  api={
    db,save,log:()=>{},effective:t=>resolvePolicy(db,t).values,
    all:()=>db.query("SELECT data FROM tickets").all().map(r=>JSON.parse(r.data)),
    get:id=>JSON.parse(db.query("SELECT data FROM tickets WHERE id=?").get(id).data),
    create:({goal,mandate})=>{
      const t={id:"T"+(api.all().length+1),project,user,goal,mandate,writable:false,phase:"open",inputs:[]};
      save(t,"create");
      return t;
    },
    run:(op,p,actor)=>{
      const t=api.get(p.id);
      if(op==="restrict") t.writable=false;
      else {
        t.inputs.push({op,p,actor});
        if(op==="answer") {t.phase="working";t.question=null;}
      }
      save(t,op);
      if(p.text==="blocked") throw Error("fixture conflict after write");
    },
  };
  call("register",reg);
});
afterEach(()=>db.close());

test("S4 off/observe/auto gate inferred events only, including exact bot rules",()=>{
  const ci={kind:"event",type:"ci.failed",actor:{kind:"bot",id:"build"},text:"main failed"};
  expect(ingest(ci)).toMatchObject({status:"observed",wouldAccept:true});
  policy({proactive:"off"});
  expect(ingest({...ci,eventId:"2"}).status).toBe("ignored");
  expect(ingest({thread:"other",eventId:"3"}).status).toBe("created");
  policy({proactive:"auto"});
  expect(ingest({...ci,eventId:"4",text:"branch failed"}).status).toBe("ignored");
  expect(ingest({...ci,eventId:"5",actor:{kind:"bot",id:"another"}}).status).toBe("ignored");
  expect(ingest({...ci,eventId:"6"}).status).toBe("created");
  expect(ingest({...ci,eventId:"7",data:{stage:"red"}}).status).toBe("context");
  expect(api.all()).toHaveLength(2);
  call("register",{...reg,collectOnly:true});
  expect(ingest({thread:"new",eventId:"8"}).status).toBe("collected");
  expect(api.all()).toHaveLength(2);
});

test("S5 ambiguous feedback waits for one explicit assignment or local dismissal",()=>{
  const a=ingest({}),b=ingest({thread:"43",eventId:"2",text:"调查预约取消"});
  call("bind",{source,space:"group",thread:"42",id:b.id});
  const raw="取消后还可打开";
  const msg=ingest({kind:"feedback",eventId:"3",text:raw});
  expect(msg).toMatchObject({status:"clarify",candidates:[a.id,b.id]});
  expect(api.get(a.id).inputs).toHaveLength(0);
  const resolved=call("resolve",{receiptId:msg.receiptId,id:a.id,text:"订单，只查原因"});
  expect(resolved.status).toBe("forwarded");
  const input=api.get(a.id).inputs[0];
  expect(input.p.text).toContain(raw);
  expect(input.p.text).toContain("只查原因");
  expect(api.get(a.id).writable).toBe(false);
  expect(api.get(b.id).inputs).toHaveLength(0);
  expect(ingest({kind:"feedback",eventId:"3",text:raw}).duplicate).toBe(true);
  expect(()=>call("resolve",{receiptId:msg.receiptId,id:b.id,text:"另选"})).toThrow();
  const other=ingest({eventId:"4",clarify:true});
  expect(call("resolve",{receiptId:other.receiptId,ignore:true,text:"不处理"}).status).toBe("ignored");
});

test("S7 durable receipts, scoped IDs, identity checks, no new work from replays",()=>{
  const first=ingest({});
  initListener(db);
  expect(ingest({actor:{id:"me",kind:"person"}})).toMatchObject({receiptId:first.receiptId,duplicate:true});
  expect(()=>ingest({text:"同 ID 不同内容"})).toThrow("冲突");
  expect(()=>ingest({version:2})).toThrow();
  expect(()=>ingest({cwd:"override"})).toThrow();
  expect(()=>ingest({space:"outside"})).toThrow();
  expect(ingest({space:"private"}).id).not.toBe(first.id);
  call("register",{...reg,source:"board",send:false});
  expect(ingest({source:"board"}).id).not.toBe(first.id);
  ask(first.id);
  const answer={kind:"answer",question:"Q1",text:"只查原因"};
  expect(ingest({...answer,eventId:"2",actor:{id:"me",kind:"bot"}}).status).toBe("unauthorized");
  expect(ingest({...answer,eventId:"3",question:"old"}).status).toBe("stale");
  expect(api.get(first.id).question.id).toBe("Q1");
  expect(ingest({...answer,eventId:"4"}).status).toBe("answered");
  expect(api.get(first.id).inputs[0].actor).toMatchObject({kind:"external",actor:"me",source,event:"4"});
  expect(api.all()).toHaveLength(3);
});

test("S3/S6 stale or failed answer cannot discard an independent valid restriction",()=>{
  const {id}=ingest({});
  ask(id);
  for(const [question,status] of [["old","stale"],["Q1","blocked"]]) {
    save({...api.get(id),writable:true},"fixture");
    expect(ingest({eventId:question,kind:"answer",question,text:"blocked",restrict:true}).status).toBe(status);
    expect(api.get(id)).toMatchObject({writable:false,question:{id:"Q1"},inputs:[]});
  }
});

test("S8 only approved origin receives minimal notices; claim, check and settle are scoped",()=>{
  policy({reply:"origin"});
  const {id}=ingest({});
  call("register",{...reg,source:"board",send:false});
  call("bind",{source:"board",space:"private",thread:"card",id});
  ask(id);
  ask(id);
  expect(list()).toHaveLength(1);
  expect(call("pull",{source:"board"}).messages).toHaveLength(0);
  const [m]=pull();
  expect(m.to).toEqual({source,space:"group",thread:"42"});
  expect(m.text).not.toContain("PRIVATE");
  expect(pull()).toHaveLength(0);
  expect(call("check",{source,...m}).allowed).toBe(true);
  expect(()=>call("settle",{...m,source:"board",status:"rejected"})).toThrow();
  expect(ack(m,"done",{externalId:"posted"}).status).toBe("done");
  expect(ack(m,"done",{externalId:"posted"}).duplicate).toBe(true);
  expect(()=>ack(m,"done",{externalId:"other"})).toThrow();
  save({...api.get(id),phase:"review",question:null,delivery:{version:1,digest:"a",summary:"PRIVATE"}},"report");
  expect(pull()[0].text).not.toContain("PRIVATE");
});

test("S8 late receipts, unknown outcomes, explicit reconciliation and safe retry",()=>{
  policy({reply:"origin"});
  const {id}=ingest({});
  call("reply",{id,text:"approved"});
  const [first]=pull();
  expect(ack(first,"retry").status).toBe("queued");
  const [next]=pull();
  expect(next.operationId).toBe(first.operationId);
  expect(next.claim).not.toBe(first.claim);
  expect(()=>ack(first,"done",{externalId:"late"})).toThrow();
  expect(ack(next,"unknown").status).toBe("unknown");
  expect(pull()).toHaveLength(0);
  const reconcile={source,operationId:next.operationId,claim:next.claim,status:"done",externalId:"posted"};
  expect(()=>call("reconcile",reconcile)).toThrow();
  expect(call("reconcile",{...reconcile,evidence:"checked platform"}).status).toBe("done");
  expect(pull()).toHaveLength(0);
  call("reply",{id,text:"second"});
  pull();
  db.exec("UPDATE outbound SET expires=0 WHERE status='claimed'");
  expect(pull()).toHaveLength(0);
  expect(list().at(-1).status).toBe("unknown");
});

test("S8 withdrew pending question; revoked outbound grants cannot resurrect old sends",()=>{
  const {id}=ingest({});
  ask(id);
  expect(list()).toHaveLength(0);
  policy({reply:"origin"});
  expect(()=>call("reply",{id,text:"pending"})).toThrow();
  call("allowReply",{id,allow:true});
  ask(id,"Q2");
  ask(id,"Q3");
  expect(list()[0].status).toBe("cancelled");
  const [m]=pull();
  policy({reply:"local"});
  expect(call("check",{source,...m})).toEqual({allowed:false,status:"unknown"});
  policy({reply:"origin"});
  expect(pull()).toHaveLength(0);
  call("register",{...reg,send:false});
  expect(()=>call("reply",{id,text:"blocked"})).toThrow();
  call("register",reg);
  expect(()=>call("reply",{id,text:"still blocked"})).toThrow();
});
