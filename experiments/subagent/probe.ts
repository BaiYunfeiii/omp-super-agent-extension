import { appendFileSync } from "node:fs";
import { threadId } from "node:worker_threads";

export default function probe(pi) {
  for (const event of ["session_start", "before_agent_start"]) {
    pi.on(event, (_, ctx) => {
      const { kind, id, depth, parentId } = ctx.agent;
      const row = JSON.stringify({ event, kind, id, depth, parentId, threadId, session: ctx.sessionManager.getSessionId() }) + "\n";
      appendFileSync(process.env.PROBE_TRACE, row);
      if (kind !== "main") return;
      // Stand-in for registering the top-level mailbox consumer.
      if (event === "session_start") appendFileSync(process.env.PROBE_CLAIMS, row);
    });
  }
}
