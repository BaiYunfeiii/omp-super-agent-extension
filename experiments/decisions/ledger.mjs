// One synthetic ticket. Input identity comes from the test harness, never from a model.
import { Database } from "bun:sqlite";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function connect(root) {
  const db = new Database(join(root, "decisions.sqlite"));
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}

export function init(db) {
  db.exec(`
    CREATE TABLE binding(session TEXT PRIMARY KEY, source TEXT NOT NULL);
    CREATE TABLE ticket(question TEXT, writable INTEGER, revision INTEGER);
    INSERT INTO ticket VALUES ('Q1',1,1);
    CREATE TABLE receipt(source TEXT, event TEXT, payload TEXT, result TEXT,
                         PRIMARY KEY(source,event));
    CREATE TABLE decision(question TEXT PRIMARY KEY, source TEXT, event TEXT, session TEXT, actor TEXT, original TEXT);
    CREATE TABLE wake(question TEXT PRIMARY KEY, revision INTEGER);
  `);
}

export function receive(db, message) {
  const {source, event, actor, question, original, restrict, kind} = message;
  const payload = JSON.stringify(message);
  return db.transaction(() => {
    const old = db.query("SELECT * FROM receipt WHERE source=? AND event=?").get(source,event);
    if (old) return old.payload === payload ? old.result : "conflict";
    let result = "unauthorized";
    // Simulated authenticated operator. A real connector must verify identity before this call.
    if (actor === "operator") {
      // A verified restriction is independent of whether the accompanying choice is stale.
      if (restrict) db.exec("UPDATE ticket SET writable=0, revision=revision+1 WHERE writable=1");
      result = "feedback";
      if (kind === "answer") {
        const won = db.query("UPDATE ticket SET question=NULL WHERE question=? RETURNING revision").get(question);
        result = won ? "accepted" : "stale";
        if (won) {
          db.query("INSERT INTO decision VALUES (?,?,?,?,?,?)")
            .run(question,source,event,message.session ?? null,actor,original);
          // A wake requests reevaluation. It never grants permission to write.
          db.query("INSERT INTO wake VALUES (?,?)").run(question,won.revision);
        }
      }
    }
    db.query("INSERT INTO receipt VALUES (?,?,?,?)").run(source,event,payload,result);
    return result;
  }).immediate();
}

// Synchronize the two real terminals and the simulated IM process before the transaction.
export async function barrier(root, source) {
  writeFileSync(join(root,source + ".ready"), "ready");
  for (let i=0; i<400; i++) {
    if (existsSync(join(root,"go"))) return;
    await Bun.sleep(40);
  }
  throw Error("race barrier timed out");
}
