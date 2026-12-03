import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const [runtime, entry, mode = "0"] = process.argv.slice(2);
if (!entry || !["0","1"].includes(mode)) throw Error("Usage: node run.mjs BUN_PATH OMP_DIST_CLI_JS [0|1]");
const parent = resolve(tmpdir()), home = mkdtempSync(join(parent, "osa-subagent-"));
const agent = join(home, "agent");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|systemroot|windir|comspec|pathext|systemdrive|lang)$/i.test(key)));
Object.assign(env, {
  HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMP: home, TEMP: home,
  XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, PI_CODING_AGENT_DIR: agent,
  OMP_DAEMON_DIR: join(home, "daemon"), OMP_DAEMON_IDLE_EXIT_GRACE_MS: "250",
  GIT_CONFIG_GLOBAL: join(home, "empty"), GIT_CONFIG_NOSYSTEM: "1", NO_COLOR: "1",
  PROBE_TRACE: join(home, "trace"), PROBE_CLAIMS: join(home, "claims"),
  HTTP_PROXY:"http://127.0.0.1:1", HTTPS_PROXY:"http://127.0.0.1:1", NO_PROXY:"127.0.0.1",
});
const rows = file => readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
let rootTurns = 0, failures = 0, successes = 0;
const reports = [];
const server = createServer(async (req, res) => {
  if (!req.url.endsWith("/chat/completions")) return res.writeHead(404).end();
  let body = "";
  req.setEncoding("utf8");
  for await (const part of req) body += part;
  const { messages } = JSON.parse(body);
  const first = JSON.stringify(messages.find(m => m.role === "user")?.content);
  let delta;
  if (first.includes("ROOT_PROBE")) {
    const last = messages.at(-1);
    if (last.role === "tool") reports.push(last.content);
    if (rootTurns === 1 && !String(last.content).includes("fixture_child_failure")) {
      res.writeHead(400).end("expected failure report before redispatch");
      return;
    }
    if (++rootTurns <= 2) {
      const args = {name:rootTurns === 1 ? "First" : "Second", task:"CHILD_PROBE: return CHILD_OK", solutionSpace:"fixed"};
      delta = {tool_calls:[{index:0,id:"task"+rootTurns,type:"function",function:{name:"task",arguments:JSON.stringify(args)}}]};
    } else delta = {content:String(last.content).includes("CHILD_OK") ? "PARENT_OK" : "MISSING_RESULT"};
  } else if (!failures) {
    failures++;
    res.writeHead(400, {"Content-Type":"application/json"});
    return res.end(JSON.stringify({error:{message:"fixture_child_failure",type:"invalid_request_error"}}));
  } else {
    successes++;
    delta = {content:"CHILD_OK"};
  }
  const chunk = (delta, finish_reason=null) => "data: " + JSON.stringify({
    id:"fixture",object:"chat.completion.chunk",created:1,model:"scripted",choices:[{index:0,delta,finish_reason}],
  }) + "\n\n";
  res.writeHead(200, {"Content-Type":"text/event-stream"});
  res.end(chunk({role:"assistant"}) + chunk(delta) + chunk({},delta.tool_calls?"tool_calls":"stop") + "data: [DONE]\n\n");
});

try {
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const origin = "http://127.0.0.1:" + server.address().port;
  mkdirSync(agent);
  const guard = join(home, "local.ts");
  writeFileSync(guard, `
    const send = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      if (new URL(input.url ?? input).origin !== "${origin}") throw Error("Local model only");
      return send(input, init);
    };
  `);
  writeFileSync(join(agent,"config.yml"),JSON.stringify({
    startup:{setupWizard:false,checkUpdate:false}, update:{auto:false}, async:{enabled:false},
    task:{crossInstance:false,workerThreads:Number(mode),batch:false,steps:false,structured:false}, retry:{enabled:false},
  }));
  writeFileSync(join(agent,"models.yml"),JSON.stringify({providers:{fixture:{
    api:"openai-completions",baseUrl:origin+"/v1",apiKey:"local-fixture",
    models:[{id:"scripted",name:"Script",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
  }}}));
  const run = promisify(execFile)(resolve(runtime), [
    "--preload",guard,resolve(entry),"--print","--model","fixture/scripted","--tools","task",
    "--no-skills","--no-rules","--no-context-files","--no-lsp","--no-title",
    "--extension",join(import.meta.dirname,"probe.ts"),"ROOT_PROBE",
  ],{cwd:home,env,windowsHide:true,timeout:60000});
  run.child.stdin.end();
  const {stdout} = await run;
  const trace = rows(env.PROBE_TRACE);
  const started = trace.filter(r=>r.event==="session_start");
  const main = started.filter(r=>r.kind==="main"), subs = started.filter(r=>r.kind==="sub");
  assert.equal(main.length,1);
  assert.equal(subs.length,2);
  assert.equal(new Set(started.map(r=>r.session)).size,3);
  assert.ok(subs.every(r=>r.parentId===main[0].id));
  assert.ok(started.every(r=>trace.some(e=>e.event==="before_agent_start" && e.session===r.session && e.kind===r.kind)));
  assert.deepEqual(rows(env.PROBE_CLAIMS),main);
  assert.equal(failures,1);
  assert.equal(successes,1);
  assert.equal(reports.length,2);
  assert.match(reports[0],/status="failed/);
  assert.match(reports[1],/status="completed"/);
  assert.match(stdout,/PARENT_OK/);
  console.log("task.workerThreads =",mode,"observed",started.map(r=>r.kind).join("/"));
  console.log("thread IDs",started.map(r=>r.threadId).join("/"));
  console.log("PASS: only main registered, failed child replaced by a distinct successful session");
} finally {
  server.close();
  server.closeAllConnections();
  assert.ok(dirname(home)===parent && basename(home).startsWith("osa-subagent-"));
  rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:150});
}
