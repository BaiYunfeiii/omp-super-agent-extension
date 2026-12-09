import {createHash} from "node:crypto";
import {setTimeout as sleep} from "node:timers/promises";
import {inside} from "./common.mjs";

function queuedAction(ticket) {
  if (ticket.phase!=="working" || ticket.hold || ticket.question ||
      ticket.handoff || ticket.pending.some(row=>row.state!=="queued")) return null;
  const job=ticket.pending[0];
  return job && (!ticket.block || job.detail?.reason==="clue") ? job : null;
}

function noticeKey(ticket) {
  if (ticket.phase==="stopped") return null;
  if (ticket.presence==="unknown") {
    const owner=ticket.assignments?.at(-1)?.id ?? ticket.pending[0]?.action ?? ticket.rev;
    return "owner:"+createHash("sha256").update(String(owner)).digest("hex");
  }
  if (ticket.presence!=="offline") return null;
  if (ticket.launchFailure && ticket.phase==="paused") return "launch:"+ticket.launchFailure.action;
  if (ticket.phase==="waiting" && ticket.question) return "question:"+ticket.question.id;
  if (ticket.phase==="check") {
    const actions=ticket.pending.filter(row=>row.state==="check").map(row=>row.action);
    return "check:"+createHash("sha256").update(JSON.stringify(actions.length ? actions : [ticket.rev])).digest("hex");
  }
  if (ticket.phase==="paused" && ticket.block) return "block:"+ticket.block.id;
  if (ticket.delivery && ["review","accepted"].includes(ticket.phase) && ticket.effective?.notify!=="blocked")
    return "report:"+ticket.delivery.version;
  return null;
}

function overlaps(ticket, other) {
  // Unprepared worktree and research tickets will each get a distinct directory.
  if (!ticket.workspace && ["worktree","research"].includes(ticket.plan?.mode)) return false;
  if (!other.workspace && ["worktree","research"].includes(other.plan?.mode)) return false;
  return (ticket.dirIdentity && ticket.dirIdentity===other.dirIdentity) ||
    inside(ticket.dir,other.dir) || inside(other.dir,ticket.dir);
}

// runWorker resolves after the process exits and its ownership record has been
// settled. It can return {busy:true} when another launcher owns the attempt.
// notify receives the ticket and event key after a durable notification claim.
export async function runDispatcher({store,runWorker,notify,idleMs=3000,pollMs=250,maxWorkers=2,signal}) {
  const active=new Map(), finished=[], busy=new Map(), failed=new Set();
  let idleSince=Date.now();
  try {
    while (!signal?.aborted) {
      const jobs=store.run("dispatch.jobs");
      if (finished.length) {
        for (const {ticket,action,result,error} of finished.splice(0)) {
          const current=jobs.find(row=>row.id===ticket.id);
          if (!current || current.presence!=="offline" || queuedAction(current)?.action!==action) continue;
          if (result?.busy || error?.code==="OSA_WORKER_BUSY") {
            const attempts=(busy.get(action)?.attempts ?? 0)+1;
            busy.set(action,{attempts,after:Date.now()+Math.max(4*pollMs,100)});
            continue;
          }
          failed.add(action);
          store.run("dispatch.fail",{id:ticket.id,action,
            reason:String(error?.message || "Worker 退出前未领取已排队的工作").slice(0,300)});
        }
        // Re-read committed failure state before sending notices or selecting jobs.
        continue;
      }

      for (const ticket of notify ? jobs : []) {
        if (active.has(ticket.id)) continue;
        const key=noticeKey(ticket);
        if (!key || !store.run("dispatch.notice",{id:ticket.id,key})) continue;
        try { await notify(ticket,key); }
        catch (error) { console.error(ticket.id+" 的桌面提醒未能确认 · "+error.message); }
      }

      const foreign=jobs.filter(ticket=>!active.has(ticket.id) &&
        (ticket.presence==="starting" || (ticket.presence==="online" && ticket.pending.length)));
      const occupied=store.run("dispatch.occupied");
      let pending=foreign.some(ticket=>ticket.pending.length);
      for (const ticket of jobs) {
        const job=queuedAction(ticket);
        if (!job || ticket.presence!=="offline" || active.has(ticket.id) || failed.has(job.action)) continue;
        const delay=busy.get(job.action);
        if (delay?.attempts>=2) continue;
        const blockers=occupied.filter(other=>overlaps(ticket,other));
        // Unknown owners require reconciliation. A known live owner can still finish.
        if (blockers.length) {
          pending ||= blockers.every(other=>["starting","online"].includes(other.presence));
          continue;
        }
        pending=true;
        if (active.size+foreign.length>=maxWorkers || (delay && Date.now()<delay.after) ||
            [...active.values()].some(other=>overlaps(ticket,other.ticket))) continue;
        const complete=(result,error)=>{
          finished.push({ticket,action:job.action,result,error});
          active.delete(ticket.id);
        };
        const wait=Promise.resolve().then(()=>runWorker(ticket))
          .then(result=>complete(result),error=>complete(undefined,error));
        active.set(ticket.id,{ticket,wait});
      }

      if (active.size || pending) idleSince=Date.now();
      else if (Date.now()-idleSince>=idleMs) return;
      await sleep(pollMs,undefined,{signal}).catch(error=>{
        if (error.name!=="AbortError") throw error;
      });
    }
  } finally {
    await Promise.all([...active.values()].map(row=>row.wait));
  }
}
