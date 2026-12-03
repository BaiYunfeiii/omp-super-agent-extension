// Windows-only. The harness owns two independent terminals, as a terminal host would.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modules = resolve(process.argv[2] ?? "node_modules");
const crash = process.argv.includes("--crash");
if (process.argv[3] !== "--host") {
  const temp = resolve(tmpdir());
  const root = mkdtempSync(join(temp, "omp-p1-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(path|pathext|systemroot|systemdrive|windir|comspec|temp|tmp)$/i.test(k)));
  Object.assign(env, {
    P1_TEMP: root, HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
    PI_CODING_AGENT_DIR: join(root, "agent"), OMP_DAEMON_DIR: join(root, "daemon"),
    OMP_DAEMON_IDLE_EXIT_GRACE_MS: "250", PI_NOTIFICATIONS: "off",
    HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1",
    TERM: "xterm-256color", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "no-git-config"),
  });
  try {
    process.exitCode = await Bun.spawn([process.execPath, import.meta.path, modules, "--host", ...(crash ? ["--crash"] : [])], {
      cwd: root, env, stdout: "inherit", stderr: "inherit",
    }).exited;
  } finally {
    assert.ok(dirname(root) === temp && basename(root).startsWith("omp-p1-"));
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
} else {
  const root = process.env.P1_TEMP;
  assert.equal(root, process.cwd());
  const pkg = join(modules, "@oh-my-pi");
  const { PtySession } = await import(pathToFileURL(join(pkg, "pi-natives/native/index.js")).href);
  const cli = join(pkg, "pi-coding-agent/dist/cli.js");
  const agent = process.env.PI_CODING_AGENT_DIR;
  mkdirSync(agent);
  writeFileSync(join(agent, "config.yml"), JSON.stringify({
    startup: { setupWizard: false, checkUpdate: false }, update: { auto: false }, task: { crossInstance: false },
  }));
  writeFileSync(join(agent, "models.yml"), JSON.stringify({ providers: {
    fixture: { api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "local",
      models: [{ id: "unused", name: "Unused", reasoning: false, input: ["text"], contextWindow: 64000, maxTokens: 2048 }] },
  }}));
  const guard = join(root, "offline.ts");
  writeFileSync(guard, 'globalThis.fetch = async () => { throw Error("network disabled in P1"); };');
  const extension = join(root, "probe.ts");
  writeFileSync(extension, `
    import {writeFileSync} from "node:fs";
    export default pi => {
      function mark(key, ctx) {
        if (!["ready","launch","before","after"].includes(key)) throw Error("unexpected marker");
        writeFileSync(key, JSON.stringify({pid:process.pid,id:ctx.sessionManager.getSessionId(),
          tty:!!(process.stdin.isTTY && process.stdout.isTTY),ui:ctx.hasUI}));
      }
      pi.on("session_start", (_,ctx)=>mark("ready",ctx));
      pi.registerCommand("p1mark",{handler:async (arg,ctx)=>mark(arg.trim(),ctx)});
    };
  `);
  const terminals = [];
  async function open(name) {
    const cwd = join(root, name);
    mkdirSync(cwd);
    const tty = new PtySession();
    let tail = "", ended;
    const exit = tty.startArgv({ application: process.execPath, cwd, cols: 110, rows: 36, timeoutMs: 90000,
      args: ["--preload", guard, cli, "--offline", "--no-title", "--no-skills", "--no-rules",
        "--no-context-files", "--no-lsp", "--model", "fixture/unused", "--extension", extension],
    }, (error, text) => { tail = (tail + (error || text)).slice(-2000); }).then(r => ended = r);
    terminals.push({ tty, exit });
    async function mark(key) {
      const file = join(cwd, key);
      for (let i = 0; i < 300 && !existsSync(file); i++) {
        if (ended) break;
        await Bun.sleep(100);
      }
      if (!existsSync(file)) throw Error(name + " missing " + key + " " + JSON.stringify({ended,tail}));
      const value = JSON.parse(readFileSync(file, "utf8"));
      assert.ok(value.tty && value.ui && value.id);
      return value;
    }
    const initial = await mark("ready");
    await Bun.sleep(600);
    return {
      initial,
      async ping(key) {
        tty.write("/p1mark " + key + "\r");
        assert.deepEqual(await mark(key), initial);
      },
      async close() {
        tty.write("/quit\r");
        const result = await exit;
        assert.equal(result.exitCode, 0, JSON.stringify(result));
        assert.ok(!result.timedOut && !result.cancelled);
      },
      async crash() {
        tty.kill();
        const result = await exit;
        assert.ok(!result.timedOut && (result.cancelled || result.exitCode !== 0));
      },
    };
  }
  try {
    const router = await open("router");
    await router.ping("launch");
    const worker = await open("worker");
    assert.notEqual(router.initial.pid, worker.initial.pid);
    assert.notEqual(router.initial.id, worker.initial.id);
    await worker.ping("before");
    if (crash) await router.crash();
    else await router.close();
    await worker.ping("after");
    await worker.close();
    console.log("PASS: same interactive Worker PID and session before/after Router " +
      (crash ? "forced termination" : "normal exit") + ", Worker quit cleanly.");
  } finally {
    for (const {tty} of terminals) if (tty.pid()) tty.kill();
    await Promise.allSettled(terminals.map(t => t.exit));
  }
}
