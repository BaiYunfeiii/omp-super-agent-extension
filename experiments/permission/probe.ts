// Only for the isolated fixture, which exposes the native write tool alone.
import { Database } from "bun:sqlite";

export default function permissions(pi) {
  const db = new Database(process.env.PROBE_DB, {create:false});
  pi.on("tool_call", (event, ctx) => {
    if (event.toolName !== "write") return;
    try {
      const row = db.query("SELECT revision,question,writable FROM ticket WHERE id=1").get();
      const why = !row ? "missing" : row.question ? "waiting" : row.writable ? "allow" : "read-only";
      db.query("INSERT INTO checks VALUES (?,?,?,?)").run(
        ctx.sessionManager.getSessionId(), event.input.path, row?.revision ?? null, why,
      );
      if (why !== "allow") return {block:true, reason:"fixture-denied-" + why};
    } catch {
      return {block:true, reason:"fixture-policy-unavailable"};
    }
  });
}
