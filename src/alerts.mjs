// One instance per active Router session. Reopening reminds once about outstanding
// feedback. Never persist a global "read" flag or include private feedback text.
export function createFeedbackAlerts() {
  let seen = new Map();
  return rows => {
    const next = new Map();
    const tickets = [];
    let total = 0;
    for (const t of rows) {
      if (t.phase !== "accepted" || t.delivery) continue;
      const notify = ["important", "progress"].includes(t.effective?.notify);
      const ids = new Set();
      const before = total;
      for (const f of t.feedback ?? []) {
        if (f.addressedBy || !f.id || ids.has(f.id)) continue;
        if (seen.get(t.id)?.has(f.id)) ids.add(f.id);
        else if (notify) {
          ids.add(f.id);
          total++;
        }
      }
      if (ids.size) next.set(t.id, ids);
      if (total > before) tickets.push(t.id);
    }
    seen = next;
    if (!tickets.length) return [];
    const target = tickets.length === 1 ? "/osa show " + tickets[0] : "/osa list";
    const scope = tickets.length === 1 ? tickets[0] : tickets.length + " 张工单";
    return [scope + " 验收后有 " + total + " 条新反馈，请查看 " + target];
  };
}
