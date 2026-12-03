// Single-ticket experiment. The harness provides one trusted local operator and two fixed roles.
// Never install this fixture in a personal profile.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export default function experiment(pi) {
  const root = process.env.OMP_FIXTURE_ROOT;
  const router = basename(process.cwd()) === "router";
  const artifact = join(root, "worker", "layout.txt");
  const digest = () => existsSync(artifact)
    ? createHash("sha256").update(readFileSync(artifact)).digest("hex") : null;
  const db = new Database(join(root, "work.sqlite"));
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS ticket(
      id TEXT PRIMARY KEY, goal TEXT, phase TEXT, worker TEXT, question TEXT, candidate TEXT,
      candidateNo INTEGER DEFAULT 0, choice TEXT, source TEXT, writable INTEGER DEFAULT 1, revision INTEGER DEFAULT 1,
      approvedRevision INTEGER, report TEXT, digest TEXT, reason TEXT)`);
  const ticket = () => db.query("SELECT * FROM ticket WHERE id='T1'").get();
  const id = ctx => ctx.agent.kind === "main" ? ctx.sessionManager.getSessionId() : null;
  const owns = ctx => !router && !!id(ctx) && id(ctx) === ticket()?.worker;
  const send = content => pi.sendMessage({customType:"work", content, display:true}, {triggerTurn:true});
  const audit = event => appendFileSync(join(root,"audit"), event+"\n");

  pi.registerCommand("order", {description:"Create fixture ticket", handler:async (goal,ctx) => {
    if (!router || !id(ctx)) return;
    db.query("INSERT INTO ticket(id,goal,phase) VALUES ('T1',?,'open')").run(goal);
  }});
  pi.registerCommand("take", {description:"Bind this Worker", handler:async (arg,ctx) => {
    if (router || !id(ctx)) return;
    const row = db.query("UPDATE ticket SET worker=?,phase='asking' WHERE id=? AND phase='open' RETURNING goal")
      .get(id(ctx),arg.trim());
    if (row) send("ORDER " + row.goal);
  }});

  // Ordinary input proposes a choice. Only explicit confirmation of this question queues work.
  pi.on("input", (event,ctx) => {
    if (!owns(ctx) || event.source !== "interactive") return;
    const text = event.text.trim();
    if (text.startsWith("/confirm ")) {
      const result = db.query(`UPDATE ticket SET choice=candidate,source='worker-terminal',
        approvedRevision=revision,phase='queued'
        WHERE worker=? AND (question || '.' || candidateNo)=? AND phase='waiting' AND candidate IS NOT NULL`)
        .run(id(ctx),text.slice(9).trim());
      ctx.ui.notify(result.changes ? "Choice saved" : "No matching open question");
      if (!result.changes) audit("confirm-refused");
      return {handled:true};
    }
    if (text && !text.startsWith("/") && ticket().phase === "waiting") {
      const row = db.query(`UPDATE ticket SET candidate=?,candidateNo=candidateNo+1
        WHERE worker=? AND phase='waiting' RETURNING question,candidateNo`).get(event.text,id(ctx));
      if (row) ctx.ui.notify("Candidate only: "+event.text+"  /confirm "+row.question+"."+row.candidateNo);
      return {handled:true};
    }
  });

  pi.registerCommand("restrict", {description:"Withdraw the fixture write permission", handler:async (_,ctx) => {
    if (router && id(ctx)) db.exec("UPDATE ticket SET writable=0,revision=revision+1");
  }});
  pi.registerCommand("permit", {description:"Change future permissions without reviving an old decision", handler:async (_,ctx) => {
    if (router && id(ctx)) db.exec("UPDATE ticket SET writable=1,revision=revision+1");
  }});
  pi.registerCommand("statusjob", {description:"Read committed state", handler:async (_,ctx) => {
    if (!id(ctx) || (!router && !owns(ctx))) return;
    const view = {...ticket(), observedDigest:digest()};
    ctx.ui.notify(JSON.stringify(view));
    // Capture exactly what the status command displayed for automated assertions.
    writeFileSync(join(root,"view.json"),JSON.stringify(view));
  }});
  pi.registerCommand("acceptjob", {description:"Accept T1 by exact delivery hash", handler:async (arg,ctx) => {
    if (!router || !id(ctx)) return;
    const result = db.query(`UPDATE ticket SET phase='accepted'
      WHERE id='T1' AND phase='review' AND digest=? AND digest=?`).run(arg.trim(),digest());
    ctx.ui.notify(result.changes ? "Accepted" : "Review no longer matches");
    audit(result.changes ? "accepted" : "accept-refused");
  }});

  pi.on("session_start", (_,ctx) => {
    if (!id(ctx)) return;
    if (owns(ctx)) {
      // Harness observed process exit before reopening. Never replay an ambiguous dispatch.
      db.query(`UPDATE ticket SET phase='check',reason='Interrupted after dispatch. Inspect artifact before retry.'
        WHERE worker=? AND phase IN ('sent','writing')`).run(id(ctx));
    }
    writeFileSync("ready", JSON.stringify({pid:process.pid,id:id(ctx),ui:ctx.hasUI,tty:!!process.stdin.isTTY,
      file:ctx.sessionManager.getSessionFile()}));
    if (router) return;
    ctx.setInterval(() => {
      // Fault injection: the harness withholds this marker until the first process has stopped.
      if (!existsSync(join(root,"deliver")) || !owns(ctx) || !ctx.isIdle()) return;
      const row = db.query(`UPDATE ticket SET
        phase=CASE WHEN writable=1 AND approvedRevision=revision THEN 'sent' ELSE 'paused' END,
        reason=CASE WHEN writable=1 AND approvedRevision=revision THEN NULL ELSE 'Authority changed. Reassess.' END
        WHERE worker=? AND phase='queued' RETURNING phase,choice`).get(id(ctx));
      if (row?.phase === "sent") {
        audit("dispatch");
        send("CHOICE " + row.choice);
      }
    },120);
  });

  pi.on("tool_call", (event,ctx) => {
    if (!owns(ctx) || event.toolName !== "write" || event.input.path !== "layout.txt")
      return {block:true,reason:"Outside fixture"};
    const grant = db.query(`UPDATE ticket SET phase='writing' WHERE worker=? AND phase='sent'
      AND writable=1 AND approvedRevision=revision`).run(id(ctx));
    if (!grant.changes) return {block:true,reason:"No current write grant"};
    audit("write-admitted");
  });
  let wrote = false;
  pi.on("tool_result", (event,ctx) => {
    if (owns(ctx) && event.toolName === "write" && !event.isError) {
      wrote = true;
      audit("write-completed");
    }
  });
  pi.on("agent_end", (event,ctx) => {
    if (!owns(ctx) || event.willContinue) return;
    const last = event.messages.at(-1);
    if (last?.role !== "assistant" || last.stopReason !== "stop") return;
    const text = last.content.filter(p => p.type==="text").map(p => p.text).join("");
    let report;
    try { report = JSON.parse(text); } catch { return; }
    if (report.question === "Q1") {
      db.query("UPDATE ticket SET phase='waiting',question='Q1' WHERE worker=? AND phase='asking'").run(id(ctx));
    } else if (wrote && report.summary && digest()) {
      db.query(`UPDATE ticket SET phase='review',report=?,digest=?
        WHERE worker=? AND phase='writing' AND writable=1 AND approvedRevision=revision`)
        .run(report.summary,digest(),id(ctx));
    }
  });
}
