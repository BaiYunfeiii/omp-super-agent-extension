import {test} from "bun:test";
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {runDispatcher} from "../src/dispatcher.mjs";

function ticket(id, directory, extra={}) {
  return {
    id, dir:resolve(directory), phase:"working", presence:"offline",
    pending:[{action:id+"-job",state:"queued"}], ...extra,
  };
}

function fixture(tickets, runWorker, manual=[]) {
  const notices=[], claims=new Set();
  const store={run(op,params) {
    if (op==="dispatch.jobs") return structuredClone(tickets);
    if (op==="dispatch.occupied") return structuredClone([...tickets,...manual].filter(row=>row.presence!=="offline"));
    const {id,action,key,reason}=params;
    const current=tickets.find(row=>row.id===id);
    if (op==="dispatch.notice") {
      assert.ok(current);
      const event=id+":"+key;
      if (claims.has(event)) return false;
      claims.add(event);
      return true;
    }
    assert.equal(op,"dispatch.fail");
    assert.equal(current.presence,"offline");
    assert.equal(current.pending[0]?.action,action);
    Object.assign(current,{phase:"paused",pending:[],launchFailure:{action,reason}});
    return structuredClone(current);
  }};
  return {notices,run:()=>runDispatcher({
    store, idleMs:15, pollMs:5,
    runWorker:row=>runWorker(tickets.find(current=>current.id===row.id)),
    notify:(row,key)=>{
      if (key.startsWith("report:") && !row.hosted)
        assert.equal(tickets.find(ticket=>ticket.id===row.id).presence,"offline");
      notices.push([row.id,key]);
    },
  })};
}

test("dispatch starts independent jobs together, serializes a shared directory and notifies after release",async ()=>{
  const tickets=[ticket("T1","shared"),ticket("T2","shared"),ticket("T3","separate")];
  const sequence=[];
  const {run,notices}=fixture(tickets,async row=>{
    if (row.id==="T2") assert.ok(sequence.includes("release T1"));
    sequence.push("start "+row.id);
    row.presence="online";
    await sleep(15);
    Object.assign(row,{phase:"review",pending:[],delivery:{version:"V1"}});
    await sleep(15);
    sequence.push("release "+row.id);
    row.presence="offline";
  });
  await run();
  assert.deepEqual(sequence.slice(0,2),["start T1","start T3"]);
  assert.deepEqual(notices,[["T1","report:V1"],["T3","report:V1"],["T2","report:V1"]]);
  await run();
  assert.equal(notices.length,3);
});

test("dispatch skips holds and unknown owners and parks a permanent launch error",async ()=>{
  const tickets=[
    ticket("T1","held",{hold:{id:"H1"}}),
    ticket("T2","unknown",{presence:"unknown",assignments:[{id:"private-token"}]}),
    ticket("T3","broken"),
    ticket("T4","blocked",{phase:"paused",pending:[],block:{id:"B1"}}),
    ticket("T5","question",{phase:"waiting",pending:[],question:{id:"Q1"}}),
  ];
  const started=[];
  const {run,notices}=fixture(tickets,async row=>{
    started.push(row.id);
    throw Error("OMP startup failed");
  });
  await run();
  await run();
  assert.deepEqual(started,["T3"]);
  assert.equal(tickets[2].phase,"paused");
  assert.match(notices[0][1],/^owner:[a-f0-9]+$/);
  assert.deepEqual(notices.slice(1),[["T4","block:B1"],["T5","question:Q1"],["T3","launch:T3-job"]]);
});

test("dispatch backs off transient start contention and does not pause the queued job",async ()=>{
  const tickets=[ticket("T1","project")];
  let attempts=0;
  const {run,notices}=fixture(tickets,async row=>{
    attempts++;
    if (attempts<=3) return {busy:true};
    Object.assign(row,{phase:"accepted",pending:[],delivery:{version:"V1"}});
  });
  await run();
  assert.equal(attempts,4);
  assert.deepEqual(notices,[["T1","report:V1"]]);
});

test("dispatch waits for a manually opened Worker to release the directory",async ()=>{
  const manual=ticket("T1","shared",{presence:"online",pending:[]});
  const queued=ticket("T2","shared");
  const {run,notices}=fixture([queued],async row=>{
    assert.equal(manual.presence,"offline");
    Object.assign(row,{phase:"review",pending:[],delivery:{version:"V1"}});
  },[manual]);
  const done=run();
  await sleep(25);
  assert.equal(queued.phase,"working");
  manual.presence="offline";
  await done;
  assert.deepEqual(notices,[["T2","report:V1"]]);
});

test("bound PTY remains observable after delivery, frees capacity, keeps its directory and only notifies once",async()=>{
  const t=ticket("T1","shared"),same=ticket("T2","shared"),other=ticket("T3","other");
  const legacy=ticket("T4","legacy",{presence:"online",backgroundSlot:true,pending:[]});
  const started=[];
  const {run,notices}=fixture([t,same,other],async row=>{
    started.push(row.id);
    if(row===t) {
      Object.assign(t,{presence:"online",hosted:true,backgroundSlot:true,
        assignments:[{id:"generation",autoAction:"T1-job"}]});
      return {hosted:true};
    }
    Object.assign(row,{phase:"accepted",pending:[]});
  },[legacy]);
  const done=run();
  try {
    await sleep(35);
    assert.deepEqual(started,["T1"]);
    Object.assign(t,{phase:"review",delivery:{version:"V1"},pending:[],backgroundSlot:false});
    await sleep(40);
    assert.deepEqual(started,["T1","T3"]);
    assert.deepEqual(notices,[["T1","report:V1"]]);
    Object.assign(t,{phase:"waiting",delivery:null,question:{id:"Q2"}});
    await sleep(35);
    assert.deepEqual(notices,[["T1","report:V1"],["T1","question:Q2"]]);
  } finally {Object.assign(t,{presence:"offline",hosted:false});}
  await done;
  await run();
  assert.deepEqual(started,["T1","T3","T2"]);
  assert.equal(notices.length,2);
});
