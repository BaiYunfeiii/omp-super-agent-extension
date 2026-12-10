import {createInterface} from "node:readline";

// The extension owns delivery, authority and the report. The RPC transport
// stays open until the final OMP turn and any queued ticket input have settled.
export function waitForWorker(child, lookup,exitRequested=()=>false) {
  return new Promise((resolve, reject) => {
    let active = false, bound = false, ended = false, failed;
    let shutdown;
    const lines = createInterface({input: child.stdout});
    const startup = setTimeout(() => {
      stop(Error("后台 Worker 未能及时绑定原会话"));
    }, 30_000);

    function stop(error) {
      if (ended) return;
      ended = true;
      failed = error;
      child.stdin.end();
      shutdown = setTimeout(() => child.kill(), 10_000);
    }

    function check() {
      if (ended) return;
      try {
        const ticket = lookup();
        if (!bound && ticket.owner?.pid === child.pid) {
          bound = true;
          clearTimeout(startup);
        }
        const awaitingWork = ticket.phase === "working" &&
          ticket.pending.some(job => ["queued", "running"].includes(job.state));
        if (!active && bound && (!awaitingWork || exitRequested())) stop();
      } catch (error) {
        stop(error);
      }
    }

    const poll = setInterval(check, 250);
    lines.on("line", line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === "agent_start") active = true;
      if (event.type === "session_settled") {
        active = false;
        check();
      }
      if (event.type === "extension_error") stop(Error("后台 Worker 的 OMP 扩展启动或运行失败"));
    });
    child.stdin.on("error", () => {});
    child.stderr.resume();
    child.once("error", error => { failed = error; });
    child.once("close", code => {
      clearTimeout(startup);
      clearInterval(poll);
      clearTimeout(shutdown);
      lines.close();
      if (failed || !bound || code !== 0 || !ended) {
        reject(failed ?? Error("后台 Worker 意外退出，请核对工单和原会话"));
      } else {
        resolve(code);
      }
    });
  });
}
