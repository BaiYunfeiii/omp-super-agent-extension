import {spawn} from "node:child_process";
import {closeSync, openSync} from "node:fs";
import {join, resolve as absolutePath} from "node:path";
import {fileURLToPath} from "node:url";

const entry = fileURLToPath(new URL("../bin/osa.mjs", import.meta.url));
const queueOperations = new Set(["run", "answer", "confirm", "resume", "clue", "feedback", "reconcile"]);

export function shouldWakeDispatcher(operation, ticket) {
  return queueOperations.has(operation) && (ticket?.delegation || ticket?.listenerWake) && ticket.presence === "offline" &&
    ticket.pending.some(job => job.state === "queued");
}

export async function startDispatcher(runtime, home,watchLauncher) {
  const log = openSync(join(home, "dispatch.log"), "a");
  try {
    const env={...process.env, OSA_HOME:home};
    delete env.OSA_WATCH_LAUNCHER;
    if(watchLauncher) env.OSA_WATCH_LAUNCHER=String(watchLauncher);
    if (env.OSA_OMP_CLI) env.OSA_OMP_CLI=absolutePath(env.OSA_OMP_CLI);
    const child = spawn(runtime, [entry, "dispatch"], {
      cwd: home, detached: true, windowsHide: true, stdio: ["ignore", log, log],
      env,
    });
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
    return child.pid;
  } finally {
    closeSync(log);
  }
}
