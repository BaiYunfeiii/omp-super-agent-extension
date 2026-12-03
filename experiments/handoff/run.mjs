// Synthetic P4/P6 probe. Never open a session supplied by the caller.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

if (process.argv.length !== 4) throw Error("Usage: node run.mjs BUN_PATH OMP_DIST_CLI_JS");
const [bun, cli] = process.argv.slice(2).map(p => resolve(p));
const parent = realpathSync(tmpdir()), root = mkdtempSync(join(parent, "osa-handoff-"));
const agent = join(root, "agent"), cwd = join(root, "work"), ledger = join(root, "ticket.sqlite");
const read = path => readFileSync(path, "utf8");
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const db = new DatabaseSync(ledger);
db.exec("CREATE TABLE ticket(id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
const load = () => JSON.parse(db.prepare("SELECT value FROM ticket WHERE id=1").get().value);
const save = ticket => db.prepare("INSERT OR REPLACE INTO ticket VALUES (1,?)").run(JSON.stringify(ticket));
const replaceIfCurrent = (before, after) => db.prepare("UPDATE ticket SET value=? WHERE id=1 AND value=?")
  .run(JSON.stringify(after), JSON.stringify(before)).changes === 1;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(path|pathext|systemroot|windir|comspec|systemdrive)$/i.test(k)));
Object.assign(env, {
  HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, TEMP: root, TMP: root,
  XDG_CONFIG_HOME: root, XDG_CACHE_HOME: root, XDG_DATA_HOME: root, PI_CODING_AGENT_DIR: agent,
  OMP_DAEMON_DIR: join(root,"daemon"), OMP_DAEMON_IDLE_EXIT_GRACE_MS: "250",
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root,"empty"),
});

const calls = [];
const server = createServer(async (req, res) => {
  if (!req.url.endsWith("/chat/completions")) return res.writeHead(404).end();
  let body = "";
  req.setEncoding("utf8");
  for await (const chunk of req) body += chunk;
  const text = JSON.stringify(JSON.parse(body).messages.at(-1).content);
  calls.push(text);
  if (text.includes("hold-first-turn")) return;
  const part = (delta, finish_reason = null) => "data: " + JSON.stringify({
    id:"fixture", object:"chat.completion.chunk", model:"local", created:1,
    choices:[{index:0,delta,finish_reason}],
  }) + "\n\n";
  res.writeHead(200, {"Content-Type":"text/event-stream"});
  res.end(part({role:"assistant"}) + part({content:"fixture-received"}) + part({}, "stop") + "data: [DONE]\n\n");
});

async function until(fn, label) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result;
    await sleep(60);
  }
  throw Error("timeout: " + label);
}

// Only one fixture process at a time. Observe exit before changing any files.
async function withSession(resume, fn) {
  const child = spawn(bun, ["--preload",join(root,"local.ts"),cli,"--mode","rpc","--model","fixture/local",
    "--no-tools","--no-extensions","--no-skills","--no-rules","--no-context-files","--no-title","--no-lsp",
    ...(resume ? ["--resume",resume] : [])], {env,cwd,windowsHide:true,stdio:"pipe"});
  const replies = new Map();
  let sequence = 0, closed = false, diagnostic = "";
  const exit = new Promise(done => child.once("close", () => { closed = true; done(); }));
  child.on("error", e => { diagnostic += e.message; });
  child.stdin.on("error", e => { diagnostic += e.message; });
  child.stderr.on("data", b => { diagnostic = (diagnostic + b).slice(-1200); });
  createInterface({input:child.stdout}).on("line", line => {
    try {
      const e = JSON.parse(line);
      if (e.type === "response") replies.set(e.id,e);
    } catch { /* startup text */ }
  });
  async function rpc(type, args = {}) {
    const id = String(++sequence);
    child.stdin.write(JSON.stringify({type,id,...args}) + "\n");
    const r = await until(() => {
      if (closed) throw Error("OMP exited: " + diagnostic);
      return replies.get(id);
    },type);
    if (!r.success) throw Error(r.error);
    return r.data;
  }
  try {
    const state = await rpc("get_state");
    return await fn(state, rpc);
  } finally {
    if (!closed) child.kill("SIGKILL");
    await exit;
  }
}
async function exchange(rpc, message) {
  await rpc("prompt",{message});
  await until(async () => JSON.stringify(await rpc("get_messages")).includes("fixture-received")
    && !(await rpc("get_state")).isStreaming, "reply");
}

// No write tools. Only publish a new active binding after its history exists.
async function handoff(approval, {afterOpen, beforePublish} = {}) {
  const t = load();
  if (t.candidate) return "reconcile candidate";
  if (!existsSync(t.workspace)) return "missing directory";
  if (realpathSync(t.workspace) !== cwd || !existsSync(t.artifact) || digest(t.artifact) !== t.sha)
    return "inspect evidence";
  if (approval?.ticket !== t.id || approval.revision !== t.revision || approval.action !== "handoff")
    return "approval required";
  return withSession(null, async (state, rpc) => {
    assert.ok(!t.sessions.includes(state.sessionId));
    afterOpen?.();
    const pending = {...t,candidate:state.sessionId};
    if (!replaceIfCurrent(t,pending)) return "ticket changed";
    await exchange(rpc, "仅核对交接记录并保持待答。不要实施或重发。\n" + JSON.stringify(t));
    await until(() => existsSync(state.sessionFile) && read(state.sessionFile).includes("fixture-received"),"new history");
    beforePublish?.();
    const next = {...t,revision:t.revision+1,sessions:[...t.sessions,state.sessionId]};
    if (!replaceIfCurrent(pending,next)) return "reconcile candidate";
    return "waiting";
  });
}

try {
  await new Promise(done => server.listen(0,"127.0.0.1",done));
  const origin = "http://127.0.0.1:" + server.address().port;
  mkdirSync(agent);
  mkdirSync(cwd);
  writeFileSync(join(root,"local.ts"), `
    const send = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      if (new URL(input.url ?? input).origin !== "${origin}") throw Error("local model only");
      return send(input,init);
    };`);
  writeFileSync(join(agent,"config.yml"), JSON.stringify({
    startup:{setupWizard:false,checkUpdate:false}, update:{auto:false}, task:{crossInstance:false},
  }));
  writeFileSync(join(agent,"models.yml"), JSON.stringify({providers:{fixture:{
    api:"openai-completions",baseUrl:origin+"/v1",apiKey:"fixture",
    models:[{id:"local",name:"Local",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
  }}}));

  const request = "hold-first-turn 原话保存在工单";
  save({request});
  const first = await withSession(null, async (state,rpc) => {
    await rpc("prompt",{message:request});
    await until(() => calls.some(x => x.includes("hold-first-turn")), "first request");
    return state;
  });
  assert.equal(load().request, request);
  const persisted = existsSync(first.sessionFile);
  const retained = persisted && read(first.sessionFile).includes("hold-first-turn");
  console.log("Interrupted before first reply: file",persisted,"request on disk",retained,"ticket intact");

  const old = await withSession(null, async (state,rpc) => {
    await exchange(rpc,"old-history-marker");
    await until(() => existsSync(state.sessionFile) && read(state.sessionFile).includes("fixture-received"),"persist");
    return state;
  });
  const artifact = join(cwd,"notes.txt");
  writeFileSync(artifact,"observed failure");
  const t = {
    id:"T6",revision:1,sessions:[old.sessionId],workspace:cwd,artifact,sha:digest(artifact),
    request:"调查取消后仍能打开的原因",mandate:"可准备修复预览，禁止发布",question:"Q7 是否实施？",
    status:"waiting",outbound:{id:"post-9",status:"unknown"},
  };
  save(t);
  // Corrupt only a synthetic transcript inside this unique temporary profile.
  assert.ok(realpathSync(old.sessionFile).startsWith(root + sep));
  writeFileSync(old.sessionFile,'{"broken":');
  const damaged = digest(old.sessionFile);
  const count = calls.length;
  let outcome;
  try {
    outcome = await withSession(old.sessionId, async (state,rpc) => {
      if (state.sessionId !== old.sessionId) return "different identity";
      return JSON.stringify(await rpc("get_messages")).includes("old-history-marker") ? "intact" : "missing history";
    });
  } catch (e) {
    if (!/not found|no session|invalid|cannot find|could not find/i.test(e.message)) throw e;
    outcome = "resume rejected";
  }
  assert.notEqual(outcome,"intact");
  console.log("Damaged transcript:",outcome);
  const approval = {ticket:t.id,revision:1,action:"handoff"};
  const missing = join(root,"missing");
  save({...t,workspace:missing});
  assert.equal(await handoff(approval),"missing directory");
  assert.ok(!existsSync(missing));
  save(t);
  assert.equal(await handoff(null),"approval required");
  const tighter = {...t,revision:2,mandate:"只读调查，禁止修改或发布"};
  function concurrentUpdate(value) {
    const other = new DatabaseSync(ledger);
    try { other.prepare("UPDATE ticket SET value=? WHERE id=1").run(JSON.stringify(value)); }
    finally { other.close(); }
  }
  assert.equal(await handoff(approval,{afterOpen:() => concurrentUpdate(tighter)}),"ticket changed");
  assert.deepEqual(load(),tighter);
  Object.assign(t,tighter);
  assert.equal(await handoff(approval),"approval required");
  writeFileSync(artifact,"unexpected change");
  assert.equal(await handoff({...approval,revision:2}),"inspect evidence");
  writeFileSync(artifact,"observed failure");
  assert.equal(calls.length,count);
  console.log("PASS missing directory, absent/stale approval and changed evidence block handoff");
  console.log("PASS concurrent restriction survives candidate startup, no stale handoff sent");
  assert.equal(await handoff({...approval,revision:2},{
    beforePublish:() => concurrentUpdate({...load(),revision:3,question:"Q8 是否继续只读调查？"}),
  }),"reconcile candidate");
  const conflict = load();
  assert.ok(conflict.candidate && conflict.question.startsWith("Q8"));
  assert.deepEqual(conflict.sessions,[old.sessionId]);
  assert.equal(await handoff({...approval,revision:3}),"reconcile candidate");
  assert.equal(calls.length,count+1);
  // The fixture knows the tool-free candidate exited. Simulate explicit reconciliation.
  const {candidate,...current} = conflict;
  const reconciled = {...current,revision:4,retired:[candidate]};
  assert.ok(replaceIfCurrent(conflict,reconciled));
  console.log("PASS late binding rejected, pending candidate blocks repeat until reconciliation");
  assert.equal(await handoff({...approval,revision:4}),"waiting");
  const next = load();
  assert.ok(next.sessions[1] && next.sessions[1] !== old.sessionId);
  assert.deepEqual(next,{...reconciled,revision:5,sessions:[old.sessionId,next.sessions[1]]});
  assert.equal(await handoff({...approval,revision:4}),"approval required");
  const history = await withSession(next.sessions[1], async (state,rpc) => {
    assert.equal(state.sessionId,next.sessions[1]);
    return JSON.stringify(await rpc("get_messages"));
  });
  assert.equal(calls.length,count+2);
  for (const s of [t.id,t.request,t.mandate,next.question,t.sha,t.outbound.id,"unknown",old.sessionId]) {
    assert.ok(calls.at(-1).includes(s),s);
    assert.ok(history.includes(s),s);
  }
  assert.equal(digest(old.sessionFile),damaged);
  assert.equal(digest(artifact),t.sha);
  console.log("PASS new session retained ticket, tighter mandate, pending question and uncertain operation after restart");
} finally {
  db.close();
  server.close();
  server.closeAllConnections();
  assert.ok(dirname(root) === parent && basename(root).startsWith("osa-handoff-"));
  rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:150});
}
