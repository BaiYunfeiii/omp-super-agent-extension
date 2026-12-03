// One real OMP invocation, five sequential native writes. The driver simulates
// a trusted human response and a policy change between successive tool calls.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

const [runtime, entry] = process.argv.slice(2);
if (!entry) throw Error("Usage: node run.mjs BUN_PATH OMP_DIST_CLI_JS");
const parent = resolve(tmpdir()), home = mkdtempSync(join(parent, "osa-permission-"));
const agent = join(home, "agent"), cwd = join(home, "work");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(path|systemroot|windir|comspec|pathext|systemdrive|lang)$/i.test(k)));
Object.assign(env, {
  HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMP: home, TEMP: home,
  XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, PI_CODING_AGENT_DIR: agent,
  OMP_DAEMON_DIR: join(home, "daemon"), OMP_DAEMON_IDLE_EXIT_GRACE_MS: "250",
  GIT_CONFIG_GLOBAL: join(home, "empty"), GIT_CONFIG_NOSYSTEM: "1", NO_COLOR: "1",
  PROBE_DB: join(home, "state.sqlite"),
  HTTP_PROXY:"http://127.0.0.1:1", HTTPS_PROXY:"http://127.0.0.1:1", NO_PROXY:"127.0.0.1",
});
const db = new DatabaseSync(env.PROBE_DB);
db.exec(`CREATE TABLE ticket(id INTEGER PRIMARY KEY, revision INTEGER, question TEXT, writable INTEGER);
  INSERT INTO ticket VALUES (1,1,'Q2',1);
  CREATE TABLE checks(session TEXT, path TEXT, revision INTEGER, why TEXT);`);
const answer = db.prepare("UPDATE ticket SET question=NULL, revision=revision+1 WHERE id=1 AND question=?");
const expected = [
  ["waiting.txt", 1, "waiting"],
  ["stale.txt", 1, "waiting"],
  ["approved.txt", 2, "allow"],
  ["restricted.txt", 3, "read-only"],
  ["missing.txt", null, "missing"],
];
let step = 0, failure;
const server = createServer(async (req,res) => {
  try {
    if (!req.url.endsWith("/chat/completions")) return res.writeHead(404).end();
    let body = "";
    req.setEncoding("utf8");
    for await (const part of req) body += part;
    const last = JSON.parse(body).messages.at(-1);
    if (step > 0) {
      const [file, , why] = expected[step-1];
      assert.equal(last.role,"tool");
      assert.equal(existsSync(join(cwd,file)),why === "allow",file);
      if (why !== "allow") assert.ok(JSON.stringify(last.content).includes("fixture-denied-" + why));
    }
    // Change state only after seeing the previous result. No second user prompt.
    if (step === 1) assert.equal(answer.run("Q1").changes,0);
    if (step === 2) assert.equal(answer.run("Q2").changes,1);
    if (step === 3) db.exec("UPDATE ticket SET revision=3,writable=0 WHERE id=1");
    if (step === 4) db.exec("DELETE FROM ticket WHERE id=1");
    const delta = step === expected.length ? {content:"PROBE_DONE"} : {
      tool_calls:[{index:0,id:"write"+step,type:"function",function:{
        name:"write",arguments:JSON.stringify({path:expected[step][0],content:"fixture-"+step}),
      }}],
    };
    step++;
    const chunk = (delta,finish_reason=null) => "data: " + JSON.stringify({
      id:"fixture",object:"chat.completion.chunk",created:1,model:"scripted",choices:[{index:0,delta,finish_reason}],
    }) + "\n\n";
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.end(chunk({role:"assistant"})+chunk(delta)+chunk({},delta.tool_calls?"tool_calls":"stop")+"data: [DONE]\n\n");
  } catch (error) {
    failure ??= error;
    res.writeHead(400).end("fixture assertion failed");
  }
});

try {
  await new Promise(done => server.listen(0,"127.0.0.1",done));
  const origin = "http://127.0.0.1:" + server.address().port;
  mkdirSync(agent);
  mkdirSync(cwd);
  const guard = join(home,"local.ts");
  writeFileSync(guard,`
    const send = globalThis.fetch;
    globalThis.fetch = (input,init) => {
      if (new URL(input.url ?? input).origin !== "${origin}") throw Error("Local model only");
      return send(input,init);
    };
  `);
  writeFileSync(join(agent,"config.yml"),JSON.stringify({
    startup:{setupWizard:false,checkUpdate:false},update:{auto:false},task:{crossInstance:false},retry:{enabled:false},
  }));
  writeFileSync(join(agent,"models.yml"),JSON.stringify({providers:{fixture:{
    api:"openai-completions",baseUrl:origin+"/v1",apiKey:"local-fixture",
    models:[{id:"scripted",name:"Script",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
  }}}));
  const run = promisify(execFile)(resolve(runtime), [
    "--preload",guard,resolve(entry),"--print","--model","fixture/scripted","--tools","write",
    "--no-skills","--no-rules","--no-context-files","--no-lsp","--no-title",
    "--extension",join(import.meta.dirname,"probe.ts"),"Run the local fixture.",
  ], {cwd,env,windowsHide:true,timeout:60000});
  run.child.stdin.end();
  const {stdout} = await run.catch(error => { throw failure ?? error; });
  if (failure) throw failure;
  assert.match(stdout,/PROBE_DONE/);
  assert.equal(step,expected.length+1);
  const checks = db.prepare("SELECT * FROM checks ORDER BY rowid").all();
  assert.equal(new Set(checks.map(r=>r.session)).size,1);
  assert.deepEqual(checks.map(r=>[r.path,r.revision,r.why]),expected);
  assert.equal(readFileSync(join(cwd,"approved.txt"),"utf8").trim(),"fixture-2");
  for (const [file,,why] of expected) assert.equal(existsSync(join(cwd,file)),why === "allow");
  console.log("PASS same session, native write gates:",checks.map(r=>r.why).join(" -> "));
} finally {
  server.close();
  server.closeAllConnections();
  db.close();
  assert.ok(dirname(home)===parent && basename(home).startsWith("osa-permission-"));
  rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:150});
}
