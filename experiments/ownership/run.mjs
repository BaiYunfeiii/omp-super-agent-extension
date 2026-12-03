// P4/P5. Real competing processes and a surviving writer, synthetic Worker roles.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  realpathSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir, release } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

const parent = resolve(tmpdir());
const [role, path, ...args] = process.argv.slice(2);
const root = role ? resolve(path) : mkdtempSync(join(parent, "osa-owner-"));
assert.equal(dirname(root), parent);
assert.ok(root.startsWith(join(parent, "osa-owner-")));
const mark = name => join(root, name);
const tree = mark("project");
const output = join(tree, "writes.txt");
const read = file => readFileSync(file, "utf8");
async function waitFor(check, label) {
  const deadline = Date.now() + 15000;
  while (!check()) {
    if (Date.now() > deadline) throw Error("Timeout: " + label);
    await delay(20);
  }
}

function child(kind, ...params) {
  return spawn(process.execPath, ["--disable-warning=ExperimentalWarning", import.meta.filename,
    kind, root, ...params], {
      cwd: root, windowsHide: true, stdio: "ignore",
      // Deliberately exercise the case where a background job outlives its launcher.
      detached: kind === "delayed-write",
    });
}

if (role === "delayed-write") {
  // Represents a command started before stop. It never consults the ticket database.
  writeFileSync(mark("child.pid"), String(process.pid));
  await waitFor(() => existsSync(mark("finish")), "permission to finish fixture");
  appendFileSync(output, "old-child\n");
  writeFileSync(mark("finished"), "ok");
  process.exit(0);
}

const db = new DatabaseSync(mark("owners.sqlite"));
db.exec("PRAGMA busy_timeout=5000");
function key(dir) {
  const actual = realpathSync.native(dir);
  return process.platform === "win32" ? actual.toLowerCase() : actual;
}
const inside = (a, b) => a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);

// One short transaction covers both ticket identity and overlapping directories.
// Reservation survives a launcher crash. No timeout can grant write access.
function reserve(ticket, dir) {
  const target = key(dir);
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of db.prepare("SELECT * FROM owner").all()) {
      if (row.ticket === ticket || inside(target, row.dir) || inside(row.dir, target)) {
        db.exec("ROLLBACK");
        return null;
      }
    }
    const token = randomUUID();
    db.prepare("INSERT INTO owner VALUES (?,?,?,'starting')").run(ticket, target, token);
    db.exec("COMMIT");
    return token;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
const transition = (ticket, token, from, to) =>
  db.prepare("UPDATE owner SET phase=? WHERE ticket=? AND token=? AND phase=?")
    .run(to, ticket, token, from).changes;
function releaseAfterCheck(ticket, token, evidence) {
  if (evidence !== "all-exited") return 0;
  return db.prepare("DELETE FROM owner WHERE ticket=? AND token=? AND phase='stopping'")
    .run(ticket, token).changes;
}

if (role === "contender") {
  const [label, ticket, dir] = args;
  writeFileSync(mark("ready-" + label), "ok");
  await waitFor(() => existsSync(mark("go-" + label[0])), "race start");
  const token = reserve(ticket, dir);
  if (token) {
    assert.equal(transition(ticket, token, "starting", "running"), 1);
    appendFileSync(output, label + "\n");
  }
  writeFileSync(mark("result-" + label), token ?? "blocked");
  db.close();
} else if (role === "crash") {
  assert.ok(reserve("A", tree));
  process.exit(23); // after commit, before binding or writing
} else if (role === "old-worker") {
  const [token] = args;
  assert.equal(transition("A", token, "starting", "running"), 1);
  const job = child("delayed-write");
  job.unref();
  await waitFor(() => existsSync(mark("child.pid")), "child ready");
  db.close(); // Worker exits, child still owns unfinished work.
} else {
  assert.equal(role, undefined);
  await run();
}

async function run() {
  const processes = new Set();
  function launch(...params) {
    const proc = child(...params);
    processes.add(proc);
    return new Promise((ok, fail) => {
      proc.once("error", fail);
      proc.once("close", code => { processes.delete(proc); ok(code); });
    });
  }
  const owner = () => db.prepare("SELECT * FROM owner WHERE ticket='A'").get();
  const stop = token => assert.equal(transition("A", token, "running", "stopping"), 1);
  let done = false;
  try {
    console.log(process.platform, release(), process.version);
    mkdirSync(join(tree, "nested"), { recursive: true });
    mkdirSync(mark("project-other"));
    db.exec(`CREATE TABLE owner(ticket TEXT PRIMARY KEY, dir TEXT UNIQUE NOT NULL,
      token TEXT UNIQUE NOT NULL, phase TEXT NOT NULL) STRICT`);
    const alias = process.platform === "win32" ? mark("PROJECT") : tree;
    async function race(round, secondTicket) {
      const labels = [round + "-left", round + "-right"];
      const contenders = Promise.all([
        launch("contender", labels[0], "A", tree),
        launch("contender", labels[1], secondTicket, alias),
      ]);
      await waitFor(() => labels.every(x => existsSync(mark("ready-" + x))), "both ready");
      writeFileSync(mark("go-" + round), "start");
      assert.deepEqual(await contenders, [0, 0]);
      const results = labels.map(x => read(mark("result-" + x)));
      assert.equal(results.filter(x => x === "blocked").length, 1);
      const winner = db.prepare("SELECT ticket,token FROM owner").all();
      assert.equal(winner.length, 1);
      assert.ok(results.includes(winner[0].token));
      assert.equal(read(output).trim().split("\n").at(-1), labels[results.indexOf(winner[0].token)]);
      return winner[0];
    }
    const other = await race("1", "C");
    assert.equal(transition(other.ticket, other.token, "running", "stopping"), 1);
    assert.equal(releaseAfterCheck(other.ticket, other.token, "all-exited"), 1);
    const {token:first} = await race("2", "A");
    assert.equal(reserve("B", alias), null);
    assert.equal(reserve("B", join(tree, "nested")), null);
    assert.equal(reserve("B", root), null);
    assert.equal(reserve("A", mark("project-other")), null);
    assert.ok(reserve("B", mark("project-other")));
    stop(first);
    assert.equal(releaseAfterCheck("A", first, "all-exited"), 1);
    console.log("PASS one winner, ticket and overlapping paths excluded, sibling allowed");

    assert.equal(await launch("crash"), 23);
    const abandoned = owner().token;
    assert.equal(owner().phase, "starting");
    assert.equal(reserve("A", tree), null);
    assert.equal(transition("A", abandoned, "starting", "stopping"), 1);
    assert.equal(releaseAfterCheck("A", abandoned, "unknown"), 0);
    assert.equal(transition("A", abandoned, "starting", "running"), 0);
    // This fixture knows the crashed launcher spawned nothing.
    assert.equal(releaseAfterCheck("A", abandoned, "all-exited"), 1);
    console.log("PASS crash before binding preserves claim, unknown cannot release or rebind");

    const old = reserve("A", tree);
    assert.equal(await launch("old-worker", old), 0);
    stop(old);
    assert.equal(releaseAfterCheck("A", old, "parent-exited"), 0);
    assert.equal(reserve("A", tree), null);
    assert.equal(reserve("C", alias), null);
    writeFileSync(mark("finish"), "ok");
    await waitFor(() => existsSync(mark("finished")), "late child write after parent exit");
    assert.ok(read(output).endsWith("old-child\n"));
    // PID checks here refer only to our one known fixture child, never arbitrary user jobs.
    const pid = Number(read(mark("child.pid")));
    await waitFor(() => {
      try { process.kill(pid, 0); return false; }
      catch (e) { if (e.code === "ESRCH") return true; throw e; }
    }, "fixture child exit");
    assert.equal(releaseAfterCheck("A", old, "all-exited"), 1);
    const next = reserve("A", tree);
    assert.ok(next && next !== old);
    assert.equal(transition("A", old, "starting", "running"), 0);
    assert.equal(transition("A", next, "starting", "running"), 1);
    appendFileSync(output, "replacement\n");
    stop(next);
    assert.equal(releaseAfterCheck("A", old, "all-exited"), 0);
    assert.equal(owner().token, next);
    assert.match(read(output), /^1-(left|right)\n2-(left|right)\nold-child\nreplacement\n$/);
    assert.equal(releaseAfterCheck("A", next, "all-exited"), 1);
    console.log("PASS real late write after parent exit, replacement waits, stale release rejected");
    done = true;
  } finally {
    db.close();
    for (const proc of processes) proc.kill();
    if (done) rmSync(root, {recursive:true, force:true, maxRetries:5, retryDelay:150});
    else console.error("Failed fixture retained for inspection:", root);
  }
}
