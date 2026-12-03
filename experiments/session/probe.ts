// Disposable OMP extension. Only the fixture's two synthetic tickets exist.
import { Database } from "bun:sqlite";

export default function probe(pi) {
  const db = new Database(process.env.PROBE_DB, { create: false });
  db.exec("PRAGMA busy_timeout=3000");
  const id = ctx => ctx.agent.kind === "main" ? ctx.sessionManager.getSessionId() : null;
  const post = (content, triggerTurn = false) =>
    pi.sendMessage({ customType: "probe", content, display: true }, { triggerTurn });

  pi.registerCommand("decide", {
    description: "Fixture only: /decide question-id choice",
    handler: async (args, ctx) => {
      const [question, choice] = args.trim().split(/\s+/);
      // Only a decision for this bound session and open question can win.
      const result = db.query("UPDATE ticket SET choice=?, question=NULL WHERE session=? AND question=?")
        .run(choice, id(ctx), question);
      post(result.changes === 1 ? "accepted " + choice : "rejected");
    },
  });
  pi.registerCommand("summary", {
    description: "Read committed decisions from a new Router",
    handler: async () => post(JSON.stringify(db.query("SELECT name, choice FROM ticket ORDER BY name").all())),
  });

  // Mark uncertain BEFORE injecting. A crash on either side of send needs reconciliation.
  // Recheck the live session on every poll. Never trust the process's launch role alone.
  let stop;
  function bind(ctx) {
    stop?.();
    if (ctx.agent.kind !== "main") return;
    const poll = () => {
      if (!ctx.isIdle()) return;
      const row = db.query(`UPDATE inbox SET state='uncertain' WHERE event=(
        SELECT event FROM inbox WHERE state='queued' AND target=? ORDER BY rowid LIMIT 1
      ) RETURNING event`).get(id(ctx));
      if (row) post("event " + row.event, true);
    };
    const timer = ctx.setInterval(poll, 150);
    stop = () => ctx.clearTimer(timer);
  }
  pi.on("session_start", (_, ctx) => bind(ctx));
  pi.on("session_switch", (_, ctx) => bind(ctx));
  pi.on("session_shutdown", () => stop?.());
}
