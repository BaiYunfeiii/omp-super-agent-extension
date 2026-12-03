// Node 22 + Bun + an installed OMP CLI. No production data or model account.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [runtime, entry] = process.argv.slice(2);
if (!entry) throw Error("Usage: node run.mjs BUN_PATH OMP_DIST_CLI_JS");
const bun = resolve(runtime), cli = resolve(entry);
const parent = resolve(tmpdir()), home = mkdtempSync(join(parent, "osa-session-"));
const agent = join(home, "agent"), file = join(home, "test.sqlite");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|systemroot|windir|comspec|pathext|systemdrive|lang)$/i.test(key)));
Object.assign(env, {
  HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMP: home, TEMP: home,
  XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, PI_CODING_AGENT_DIR: agent,
  OMP_DAEMON_DIR: join(home, "daemon"), OMP_DAEMON_IDLE_EXIT_GRACE_MS: "250",
  PROBE_DB: file, GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: join(home, "empty"), NO_COLOR: "1",
});
const db = new DatabaseSync(file);
db.exec(`PRAGMA busy_timeout=3000;
  CREATE TABLE ticket(name TEXT PRIMARY KEY, session TEXT UNIQUE, question TEXT, choice TEXT, generation INTEGER DEFAULT 1);
  CREATE TABLE inbox(event TEXT PRIMARY KEY, target TEXT, state TEXT);`);
const live = new Set(), calls = [];
const server = createServer(async (req, res) => {
  if (!req.url.endsWith("/chat/completions")) return res.writeHead(404).end();
  let body = "";
  req.setEncoding("utf8");
  for await (const chunk of req) body += chunk;
  const messages = JSON.parse(body).messages;
  const last = JSON.stringify(messages.at(-1).content);
  calls.push(last);
  if (messages.at(-1).role === "tool") return; // Hold the turn after the fixture write.
  const part = (delta, finish_reason = null) => "data: " + JSON.stringify({
    id: "fixture", object: "chat.completion.chunk", model: "scripted", created: 1,
    choices: [{ index: 0, delta, finish_reason }],
  }) + "\n\n";
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const write = last.includes("hold-B");
  const delta = write ? {tool_calls:[{index:0, id:"write1", type:"function", function:{
    name:"write", arguments:JSON.stringify({path:"result.txt",content:"saved before interruption"}),
  }}]} : {content:"fixture-ok"};
  res.end(part({role:"assistant"}) + part(delta) + part({}, write ? "tool_calls" : "stop") + "data: [DONE]\n\n");
});

async function until(fn, what, timeout = 45000) {
  const end = Date.now() + timeout;
  do {
    const result = await fn();
    if (result) return result;
    await delay(80);
  } while (Date.now() < end);
  throw Error("Timed out: " + what);
}

async function open(name, resume) {
  const cwd = join(home, name);
  mkdirSync(cwd, {recursive:true});
  const proc = spawn(bun, ["--preload", join(home,"local.ts"), cli, "--mode", "rpc", "--model", "fixture/scripted",
    "--tools", "read,write", "--no-skills", "--no-rules", "--no-context-files", "--no-lsp", "--no-title",
    "--extension", join(import.meta.dirname, "probe.ts"), ...(resume ? ["--resume", resume] : [])],
    {cwd, env, windowsHide:true, stdio:"pipe"});
  live.add(proc);
  const replies = new Map();
  let errors = "", seq = 0, exited = false;
  proc.on("error", e => { errors += e.message; });
  proc.once("close", () => { exited = true; live.delete(proc); });
  proc.stderr.on("data", b => { errors = (errors + b).slice(-1800); });
  proc.stdin.on("error", e => { errors += e.message; });
  createInterface({input:proc.stdout}).on("line", line => {
    let e;
    try { e = JSON.parse(line); } catch { return; }
    if (e.type === "response") replies.set(e.id, e);
    if (e.type === "extension_error") errors += JSON.stringify(e);
  });
  async function rpc(type, args = {}) {
    const id = String(++seq);
    proc.stdin.write(JSON.stringify({id,type,...args}) + "\n");
    const reply = await until(() => {
      if (exited || errors.includes("extension_error")) throw Error(name + " stopped or extension failed");
      return replies.get(id);
    }, name + " " + type).catch(e => { throw Error(e.message + " " + errors); });
    if (!reply.success) throw Error(type + ": " + reply.error);
    return reply.data;
  }
  const state = await rpc("get_state");
  if (resume) assert.equal(state.sessionId, resume, "unexpected fork");
  return {
    ...state, cwd, rpc,
    prompt: message => rpc("prompt", {message}),
    history: async () => JSON.stringify((await rpc("get_messages")).messages),
    async stop() {
      proc.kill("SIGKILL");
      await until(() => exited, "process exit");
    },
  };
}
const lease = id => JSON.parse(execFileSync(bun, [cli, "session", "lease", "--json", "--", id],
  {cwd:home,env,windowsHide:true,encoding:"utf8",timeout:30000}));
async function seed(name) {
  const p = await open(name);
  await p.prompt("seed-" + name);
  await until(async () => (await p.history()).includes("fixture-ok") &&
    !(await p.rpc("get_state")).isStreaming && existsSync(p.sessionFile), "persist " + name);
  return p;
}

try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  mkdirSync(agent);
  writeFileSync(join(home,"local.ts"), `
    const send = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      if (new URL(input.url ?? input).origin !== "http://127.0.0.1:${server.address().port}")
        throw Error("Only the loopback model is allowed");
      return send(input, init);
    };
  `);
  writeFileSync(join(agent,"config.yml"), JSON.stringify({
    startup:{setupWizard:false,checkUpdate:false}, update:{auto:false}, task:{crossInstance:false},
  }));
  writeFileSync(join(agent, "models.yml"), JSON.stringify({providers:{fixture:{
    api:"openai-completions", baseUrl:"http://127.0.0.1:" + server.address().port + "/v1",
    apiKey:"local-fixture", models:[{id:"scripted",name:"Script",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
  }}}));
  console.log("Runtime", process.version, execFileSync(bun, ["--version"], {env,cwd:home,encoding:"utf8"}).trim(),
    JSON.parse(readFileSync(join(dirname(cli),"../package.json"))).version);
  const router = await seed("router"), a = await seed("A"), b = await seed("B");
  const bind = db.prepare("INSERT INTO ticket(name,session,question) VALUES (?,?,?)");
  bind.run("A", a.sessionId, "q1");
  bind.run("B", b.sessionId, null);
  await router.stop();
  await a.prompt("/decide old stale");
  assert.equal(db.prepare("SELECT question FROM ticket WHERE name='A'").get().question, "q1");
  await a.prompt("/decide q1 fullscreen");
  await a.prompt("/decide q1 duplicate");
  assert.equal(db.prepare("SELECT choice FROM ticket WHERE name='A'").get().choice, "fullscreen");
  console.log("PASS direct decision with Router gone, stale and duplicate answers rejected");

  const enqueue = db.prepare("INSERT OR IGNORE INTO inbox VALUES (?,?,'queued')");
  assert.equal(enqueue.run("hold-B", b.sessionId).changes, 1);
  assert.equal(enqueue.run("hold-B", b.sessionId).changes, 0);
  await until(() => calls.some(x => x.includes("hold-B")), "B received event");
  const artifact = join(b.cwd, "result.txt");
  await until(() => existsSync(artifact) && readFileSync(artifact,"utf8").includes("saved before interruption"),
    "B writes artifact before interruption");
  assert.ok(!(await a.history()).includes("hold-B"));
  const status = id => {
    const result = lease(id);
    return result.held.includes(id) ? "held" : result.unknown.includes(id) ? "unknown" : "free";
  };
  const before = status(b.sessionId);
  assert.notEqual(before, "free", "active session incorrectly reported free");
  await b.stop();
  const after = status(b.sessionId);
  console.log("Lease while running / after exit:", before, after);
  assert.notEqual(after, "held");
  // This isolated harness owns every process and observed close. An actual
  // launcher must not infer that an unknown lease means the session is free.
  assert.equal(db.prepare("SELECT state FROM inbox WHERE event='hold-B'").get().state, "uncertain");
  assert.equal(readFileSync(artifact,"utf8").trim(), "saved before interruption");
  db.exec("UPDATE ticket SET generation=2 WHERE name='B'");
  const settle = db.prepare(`UPDATE inbox SET state='checked' WHERE event='hold-B' AND state='uncertain'
    AND EXISTS (SELECT 1 FROM ticket WHERE session=inbox.target AND generation=?)`);
  assert.equal(settle.run(1).changes, 0, "late receipt must not settle a newer assignment");
  console.log("PASS file and unconfirmed delivery retained, stale generation rejected");

  await a.stop();
  assert.equal(live.size, 0);
  enqueue.run("offline-A", a.sessionId);
  const next = await seed("router2");
  await next.prompt("/summary");
  await until(async () => (await next.history()).includes("fullscreen"), "new Router sees decision");
  const restored = await open("B", b.sessionId);
  assert.ok((await restored.history()).includes("seed-B"));
  await restored.prompt("manual-reconcile-B");
  await until(async () => (await restored.history()).includes("manual-reconcile-B") &&
    !(await restored.rpc("get_state")).isStreaming, "B continues");
  assert.ok(calls.some(x => x.includes("manual-reconcile-B")));
  assert.equal(settle.run(2).changes, 1);
  const again = await open("A", a.sessionId);
  await until(() => calls.some(x => x.includes("offline-A")), "A receives offline message");
  assert.ok((await again.history()).includes("offline-A"));
  assert.ok(!(await restored.history()).includes("offline-A"));
  assert.equal(calls.filter(x => x.includes("hold-B")).length, 1);
  console.log("PASS new Router reads decision, original sessions resume, offline delivery targeted, uncertain event not replayed");

  await until(async () => !(await again.rpc("get_state")).isStreaming, "A idle");
  await again.rpc("new_session");
  const other = await again.rpc("get_state");
  assert.notEqual(other.sessionId, a.sessionId);
  console.log("New session has a durable file before its first prompt:", existsSync(other.sessionFile));
  enqueue.run("wait-for-original", a.sessionId);
  await again.prompt("unrelated-turn");
  await until(async () => (await again.history()).includes("fixture-ok") &&
    !(await again.rpc("get_state")).isStreaming, "new session replied");
  assert.equal(db.prepare("SELECT state FROM inbox WHERE event='wait-for-original'").get().state, "queued");
  await again.rpc("switch_session", {sessionPath:a.sessionFile});
  assert.equal((await again.rpc("get_state")).sessionId, a.sessionId);
  await until(async () => (await again.history()).includes("wait-for-original"), "original session rebound");
  console.log("PASS switching sessions leaves mail for its original recipient");
} finally {
  for (const proc of live) proc.kill("SIGKILL");
  server.close();
  server.closeAllConnections();
  await until(() => live.size === 0, "fixture cleanup");
  db.close();
  if (dirname(home) === parent && basename(home).startsWith("osa-session-"))
    rmSync(home, {recursive:true,force:true,maxRetries:5,retryDelay:150});
}
