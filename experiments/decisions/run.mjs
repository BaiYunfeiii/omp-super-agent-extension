// Windows ConPTY + two real OMP top-level sessions + a synthetic IM listener.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTerminals } from "../terminal/fixture.mjs";
import { barrier, connect, init, receive } from "./ledger.mjs";

const im = {source:"im",actor:"operator",kind:"answer",event:"race",question:"Q2",original:"compact"};
async function until(check, what) {
  for (let i=0; i<300; i++) {
    if (check()) return;
    await Bun.sleep(50);
  }
  throw Error("timeout: " + what);
}

if (process.argv[2] === "--im") {
  const root = process.env.OMP_FIXTURE_ROOT;
  const db = connect(root);
  await barrier(root,"im");
  receive(db,im);
  db.close();
} else {
  await withTerminals(import.meta.path, () => join(import.meta.dir,"probe.ts"), async ({root,open}) => {
    const db = connect(root);
    init(db);
    const one = sql => db.query(sql).get();
    const bind = (p,role) => db.query("INSERT INTO binding VALUES (?,?)").run(p.initial.id,role);
    let listener;
    try {
      const a = await open("router");
      const w = await open("worker");
      bind(a,"router");
      bind(w,"worker");
      await a.close();

      assert.equal(receive(db,{...im,event:"foreign",actor:"guest",question:"Q1",restrict:true}),"unauthorized");
      assert.equal(receive(db,{...im,event:"status",question:"Q1",kind:"feedback",original:"progress?"}),"feedback");
      assert.equal(one("SELECT question FROM ticket").question,"Q1");
      assert.equal(one("SELECT writable FROM ticket").writable,1);
      w.write("/pick direct Q1 fullscreen preview only");
      await until(() => one("SELECT * FROM decision WHERE question='Q1'"), "direct answer");
      const r = await open("new-router");
      bind(r,"router");
      r.write("/decisions");
      const report = join(root,"observed.json");
      await until(() => existsSync(report) && readFileSync(report).length>0, "Router summary");
      assert.deepEqual(JSON.parse(readFileSync(report,"utf8")),[
        {question:"Q1",source:"worker",event:"direct",session:w.initial.id,
          actor:"operator",original:"fullscreen preview only"},
      ]);
      console.log("PASS direct terminal decision while Router offline, source and original read by new Router");

      db.exec("UPDATE ticket SET question='Q2'");
      // Fail the last business write: a half-committed answer would strand the Worker.
      db.exec("CREATE TRIGGER fail_wake BEFORE INSERT ON wake BEGIN SELECT RAISE(ABORT,'fixture interruption'); END");
      assert.throws(() => receive(db,im), /fixture interruption/);
      assert.equal(one("SELECT question FROM ticket").question,"Q2");
      assert.equal(one("SELECT count(*) n FROM decision WHERE question='Q2'").n,0);
      assert.equal(one("SELECT count(*) n FROM receipt WHERE event='race'").n,0);
      db.exec("DROP TRIGGER fail_wake");
      console.log("PASS failed wake rolls back decision and receipt, same event eligible for retry");
      listener = Bun.spawn([process.execPath,import.meta.path,"--im"],{cwd:root,stdout:"inherit",stderr:"inherit"});
      r.write("/pick race Q2 wide");
      w.write("/pick race Q2 narrow");
      await until(() => ["im","router","worker"].every(s => existsSync(join(root,s+".ready"))), "three participants");
      writeFileSync(join(root,"go"),"go");
      assert.equal(await listener.exited,0);
      await until(() => one("SELECT count(*) n FROM receipt WHERE event='race'").n===3, "three receipts");
      const winner = one("SELECT * FROM decision WHERE question='Q2'");
      const results = db.query("SELECT source,result FROM receipt WHERE event='race'").all();
      assert.deepEqual(results.map(r=>r.result).sort(),["accepted","stale","stale"]);
      assert.equal(winner.source,results.find(x=>x.result==="accepted").source);
      assert.equal(winner.original,{im:"compact",router:"wide",worker:"narrow"}[winner.source]);
      assert.equal(one("SELECT count(*) n FROM wake WHERE question='Q2'").n,1);
      assert.equal(receive(db,im),results.find(x=>x.source==="im").result);
      assert.equal(receive(db,{...im,original:"changed"}),"conflict");
      console.log("PASS one decision and wake in three-way race, replay stable, conflict rejected; winner",winner.source);

      const eligible = () => !!one(`SELECT 1 FROM ticket,wake WHERE wake.question='Q2'
        AND ticket.question IS NULL AND writable=1 AND wake.revision=ticket.revision`);
      assert.ok(eligible());
      const late = {...im,event:"later",restrict:true,original:"compact; stop editing"};
      assert.equal(receive(db,late),"stale");
      assert.equal(one("SELECT writable FROM ticket").writable,0);
      assert.equal(eligible(),false);
      assert.deepEqual(one("SELECT * FROM decision WHERE question='Q2'"),winner);
      db.exec("UPDATE ticket SET question='Q3'");
      assert.equal(receive(db,late),"stale");
      assert.equal(one("SELECT question FROM ticket").question,"Q3");
      assert.equal(one("SELECT revision FROM ticket").revision,2);
      console.log("PASS late restriction blocks queued write without changing past answer or clearing next question");
      await w.close();
      await r.close();
      verifyAcceptance(db,root);
    } finally {
      if (listener && listener.exitCode === null) { listener.kill(); await listener.exited; }
      db.close();
    }
  });
}

// One local artifact, no active writer. Hash bytes afresh when checking a specific review.
function verifyAcceptance(db,root) {
  const path = join(root,"delivery.txt");
  const digest = () => createHash("sha256").update(readFileSync(path)).digest("hex");
  db.exec("CREATE TABLE review(version INTEGER PRIMARY KEY, digest TEXT, pending INTEGER, accepted INTEGER)");
  function publish(version) {
    db.query("INSERT INTO review VALUES (?,?,0,0)").run(version,digest());
  }
  function accept(version, afterRead = () => {}) {
    const actual = digest();
    afterRead();
    return db.query(`UPDATE review SET accepted=1 WHERE version=? AND version=(SELECT max(version) FROM review)
      AND digest=? AND pending=0 AND accepted=0 AND NOT EXISTS(SELECT 1 FROM ticket WHERE question IS NOT NULL)`)
      .run(version,actual).changes;
  }
  writeFileSync(path,"first");
  publish(1);
  assert.equal(accept(1),0); // still waiting on Q3
  assert.equal(receive(db,{...im,event:"q3",question:"Q3",original:"review only"}),"accepted");
  writeFileSync(path,"edited outside the ticket");
  assert.equal(accept(1),0);
  publish(2);
  writeFileSync(path,"first");
  assert.equal(accept(1),0); // identical bytes, superseded version
  publish(3);
  const other = connect(root);
  try {
    // Another connection records feedback between reading the artifact and committing acceptance.
    assert.equal(accept(3, () => other.exec("UPDATE review SET pending=1 WHERE version=3")),0);
    publish(4); // fixture assumes feedback was addressed in a new delivery
    assert.equal(accept(4),1);
    assert.equal(accept(4),0);
    other.exec("UPDATE review SET pending=1 WHERE version=4");
    assert.equal(db.query("SELECT count(*) n FROM review WHERE accepted=1 AND pending=0").get().n,0);
  } finally { other.close(); }
  assert.equal(db.query("SELECT count(*) n FROM review WHERE accepted=1").get().n,1);
  console.log("PASS questions, changed bytes, superseded versions and intervening feedback block acceptance");
  console.log("PASS later feedback preserves historical acceptance but blocks further delivery");
}
