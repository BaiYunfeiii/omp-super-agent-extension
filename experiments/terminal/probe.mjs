import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTerminals } from "./fixture.mjs";

const crash = process.argv.includes("--crash");
await withTerminals(import.meta.path, root => {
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
  return extension;
}, async ({open}) => {
  async function ping(terminal, key) {
    terminal.write("/p1mark " + key);
    assert.deepEqual(await terminal.mark(key), terminal.initial);
  }
  const router = await open("router");
  await ping(router, "launch");
  const worker = await open("worker");
  assert.notEqual(router.initial.pid, worker.initial.pid);
  assert.notEqual(router.initial.id, worker.initial.id);
  await ping(worker, "before");
  if (crash) await router.crash();
  else await router.close();
  await ping(worker, "after");
  await worker.close();
  console.log("PASS: same interactive Worker PID and session before/after Router " +
    (crash ? "forced termination" : "normal exit") + ", Worker quit cleanly.");
});
