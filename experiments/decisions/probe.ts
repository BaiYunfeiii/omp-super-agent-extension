import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { barrier, connect, receive } from "./ledger.mjs";

export default function probe(pi) {
  const root = process.env.OMP_FIXTURE_ROOT;
  const db = connect(root);
  const sourceOf = ctx => ctx.agent.kind === "main" &&
    db.query("SELECT source FROM binding WHERE session=?").get(ctx.sessionManager.getSessionId())?.source;
  pi.on("session_start", (_,ctx) => writeFileSync("ready", JSON.stringify({
    id:ctx.sessionManager.getSessionId(), ui:ctx.hasUI, tty:!!process.stdin.isTTY,
  })));
  pi.registerCommand("pick", {
    description: "Fixture only. Supply event ID, question ID and explicit answer.",
    handler: async (args,ctx) => {
      const source = sourceOf(ctx);
      if (!source) return;
      const [,event,question,original] = args.trim().match(/^(\w+) (\w+) (.+)$/);
      if (event === "race") await barrier(root,source);
      if (sourceOf(ctx) !== source) return;
      const result = receive(db,{source,event,session:ctx.sessionManager.getSessionId(),
        actor:"operator",kind:"answer",question,original});
      ctx.ui.notify(result);
    },
  });
  pi.registerCommand("decisions", {
    description: "Read shared decisions from a bound Router",
    handler: async (_,ctx) => {
      if (sourceOf(ctx) !== "router") return;
      const rows = db.query("SELECT * FROM decision ORDER BY question").all();
      ctx.ui.notify(JSON.stringify(rows));
      writeFileSync(join(root,"observed.json"), JSON.stringify(rows));
    },
  });
}
