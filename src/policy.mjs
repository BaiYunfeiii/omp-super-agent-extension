import { createHash } from "node:crypto";

// The first choice is the zero-configuration value. A preference can restrict
// an action. It cannot grant authority that the operator or source did not give.
export const policyChoices = Object.freeze({
  notify: ["important", "blocked", "progress"],
  acceptance: ["manual", "auto-readonly"],
  proactive: ["observe", "off", "auto"],
  reply: ["local", "origin"],
  workspace: ["auto", "worktree", "current", "readonly", "research"],
  autonomy: ["authorized", "plan"],
  split: ["independent", "together"],
  wake: ["manual", "explicit"],
  writable: [true, false],
});
const guidanceLimit = 2000;
export const defaults = Object.freeze({
  ...Object.fromEntries(Object.entries(policyChoices).map(([name, choices]) => [name, choices[0]])),
  askGuidance: "",
});

export function initPolicy(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS policy_changes (
      version INTEGER PRIMARY KEY, target TEXT NOT NULL, overrides TEXT NOT NULL,
      undo_to INTEGER, action TEXT NOT NULL, changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS policy_latest ON policy_changes(target, version);
  `);
}

function name(value, field) {
  if (typeof value !== "string" || !value.trim() || value.trim() !== value || /[\x00-\x1f]/.test(value))
    throw Error("无效的 " + field);
  return value;
}

// JSON tuples avoid collisions when user, project or ticket names contain separators.
function layers({ user = "default", project, id }) {
  const keys = [["user", name(user, "user")]];
  if (project != null) keys.push(["project", name(project, "project")], ["personal-project", user, project]);
  if (id != null) keys.push(["ticket", name(id, "id")]);
  return keys.map(key => ({ scope: key[0], target: JSON.stringify(key) }));
}

function patch(base, changes) {
  if (!changes || typeof changes !== "object" || Array.isArray(changes) || !Object.keys(changes).length)
    throw Error("patch 需要至少一个策略字段，传 null 可恢复该字段继承");
  const next = { ...base };
  for (const [key, value] of Object.entries(changes)) {
    if (!Object.hasOwn(defaults, key)) throw Error("未知策略字段 " + key);
    if (value === null) delete next[key];
    else if (key === "askGuidance") {
      // Empty text explicitly restores caution here. Null removes this layer.
      if (typeof value !== "string" || [...value].length > guidanceLimit ||
          /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(value))
        throw Error("askGuidance 需要不超过 "+guidanceLimit+" 个字符的普通文本");
      next[key] = value.trim();
    }
    else if (policyChoices[key].includes(value)) next[key] = value;
    else throw Error("无效策略 " + key + "，可选 " + policyChoices[key].join(", "));
  }
  return next;
}

function currentVersion(db) {
  return db.query("SELECT coalesce(max(version),0) AS v FROM policy_changes").get().v;
}

function latest(db, target, version) {
  const row = db.query(`SELECT version, overrides, undo_to FROM policy_changes
    WHERE target=? AND version<=? ORDER BY version DESC LIMIT 1`).get(target, version);
  if (!row) return { version: 0, overrides: {}, undo_to: null };
  const parsed = JSON.parse(row.overrides);
  return { ...row, overrides: Object.keys(parsed).length ? patch({}, parsed) : {} };
}

function resolve(db, context, version, proposed) {
  const values = { ...defaults };
  const sources = Object.fromEntries(Object.keys(values).map(key => [key, "default"]));
  const restrictions = {};
  const applied = [];
  for (const {scope, target} of layers(context)) {
    const {overrides} = proposed?.target === target ? proposed : latest(db, target, version);
    applied.push({scope, overrides});
    for (const [key, value] of Object.entries(overrides)) {
      values[key] = value;
      sources[key] = scope;
    }
    if (overrides.writable === false || overrides.workspace === "readonly")
      restrictions.writable = { value:false, scope };
    if (overrides.reply === "local") restrictions.reply = { value:"local", scope };
  }
  for (const [key, restriction] of Object.entries(restrictions)) {
    values[key] = restriction.value;
    sources[key] = restriction.scope;
  }
  return { values, sources, version, layers: applied };
}

// Can be called during ticket creation, before its row exists. Pass the full context.
export function resolvePolicy(db, context = {}) {
  const { values, sources, version } = resolve(db, context, currentVersion(db));
  return { values, sources, version };
}

function contextForCommand(db, p) {
  if (p.id == null) return { context:p };
  const row = db.query("SELECT data FROM tickets WHERE id=?").get(name(p.id, "id"));
  if (!row) throw Error("找不到工单 " + p.id);
  const ticket = JSON.parse(row.data);
  const { id, project, user = "default", policy } = ticket;
  if ((p.project != null && p.project !== project) || (p.user != null && p.user !== user))
    throw Error("工单与指定的用户或项目不匹配");
  return { context:{id, project, user}, snapshot:policy ?? null };
}

// Caller runs this and any live ticket restrictions in one immediate transaction.
// Preview never writes. Applying recomputes the impact from committed state.
export function policyCommand(db, op, p = {}) {
  const {context, snapshot} = contextForCommand(db,p);
  const version = currentVersion(db);
  const before = resolve(db,context,version);
  if (op === "policy.show") return { ...before, snapshot, choices:policyChoices,
    textFields:{askGuidance:{maxLength:guidanceLimit,live:true}} };
  const preview = op === "policy.preview";
  if (!preview && op !== "policy.apply" && op !== "policy.undo") throw Error("未知策略命令 " + op);
  if ((!preview || p.expectedVersion !== undefined) && p.expectedVersion !== version)
    throw Error("策略版本冲突。请重新预览并提交对应的 expectedVersion");
  const target = layers(context).find(layer => layer.scope === p.scope)?.target;
  if (!target) throw Error("scope 应为 user、project、personal-project 或 ticket，并提供对应标识");
  const previous = latest(db,target,version);
  const undo = op === "policy.undo" || (preview && p.undo === true);
  if ((!preview && op === "policy.apply" && p.undo) ||
      (p.reset !== undefined && typeof p.reset !== "boolean") ||
      (p.undo !== undefined && typeof p.undo !== "boolean") ||
      Number(undo) + Number(p.reset === true) + Number(p.patch !== undefined) !== 1)
    throw Error("只选择一种修改方式：patch、reset:true 或撤销");
  if (undo && previous.undo_to === null) throw Error("该范围没有可以撤销的修改");
  // Undo is itself recorded, but advances the cursor back through this scope only.
  const restored = undo ? latest(db,target,previous.undo_to) : null;
  const overrides = undo ? restored.overrides : p.reset ? {} : patch(previous.overrides,p.patch);
  const changedFields = Object.keys(defaults).filter(key => previous.overrides[key] !== overrides[key]);
  // Entering or removing a ticket's readonly workspace also changes its write cap.
  if (changedFields.includes("workspace") &&
      [previous.overrides.workspace,overrides.workspace].includes("readonly") &&
      !changedFields.includes("writable")) changedFields.push("writable");
  const changed = changedFields.length > 0;
  const proposal = { target, overrides };
  const after = resolve(db,context,version,proposal);
  if (changed) after.version++;
  const affected = [];
  if (changed) for (const {data} of db.query("SELECT data FROM tickets ORDER BY id").all()) {
    const t = JSON.parse(data);
    if (!layers(t).some(layer => layer.target === target)) continue;
    const a = resolve(db,t,version), b = resolve(db,t,version,proposal);
    if (p.scope !== "ticket" && JSON.stringify([a.values,a.sources]) === JSON.stringify([b.values,b.sources])) continue;
    b.version++;
    const tightened = [];
    if (a.values.writable && !b.values.writable) tightened.push("writable");
    if (a.values.reply === "origin" && b.values.reply === "local") tightened.push("reply");
    affected.push({id:t.id, rev:t.rev, phase:t.phase, before:a, after:b, tightened});
  }
  const action = undo ? "undo" : p.reset ? "reset" : "patch";
  const impact = createHash("sha256").update(JSON.stringify({version,target,action,overrides,affected})).digest("hex");
  if (p.expectedImpact !== undefined && p.expectedImpact !== impact) throw Error("影响范围已变，请重新预览");
  if (!preview && changed) {
    db.query(`INSERT INTO policy_changes(version,target,overrides,undo_to,action)
      VALUES (?,?,?,?,?)`).run(after.version,target,JSON.stringify(overrides),
        undo ? restored.undo_to : previous.version,action);
  }
  return { version:preview ? version : after.version, scope:p.scope, action, changed, changedFields,
    before, after, affected, impact, snapshot };
}
