import {defaults,resolvePolicy,policyCommand} from "./policy.mjs";
import {requireThat as must} from "./common.mjs";
import {interrupt,revokeWriteAccess} from "./workflow.mjs";

export const userName=()=>process.env.OSA_USER || "default";

// Ordinary preferences are pinned. Restrictions can narrow them. Asking guidance
// is advice, read live so a withdrawn exception disappears on the next lookup.
export function effectivePolicy(db,t) {
  return limited(t.policy?.values,resolvePolicy(db,t).values);
}
function limited(snapshot,current) {
  const values={...defaults,...snapshot};
  values.askGuidance=current.askGuidance;
  if(!current.writable || values.workspace==="readonly") values.writable=false;
  if(current.reply!=="origin") values.reply="local";
  return values;
}
const keys=Object.keys(defaults);
const workspace=t=>t.workspace?.mode ?? t.plan?.mode ?? "existing";

// Project/user preferences affect future tickets. A ticket edit only adopts
// the fields it touched. A narrowing cap is pinned even if its layer later relaxes.
function plan(t,before,after,fields) {
  const previous=t.policy ?? {};
  const snapshot={version:fields.length ? after.version : (previous.version ?? 0),
    values:{...defaults,...previous.values},sources:{},versions:{}};
  for(const key of keys) {
    const adopt=fields.includes(key);
    if(adopt) snapshot.values[key]=after.values[key];
    snapshot.sources[key]=adopt ? after.sources[key] : (previous.sources?.[key] ?? "default");
    snapshot.versions[key]=adopt ? after.version : (previous.versions?.[key] ?? previous.version ?? 0);
  }
  const effectiveBefore=limited(previous.values,before.values);
  const effectiveAfter=limited(snapshot.values,after.values);
  const planChanged=effectiveBefore.autonomy!==effectiveAfter.autonomy;
  const hasGrant=!!t.writable || t.accessSnapshot?.write==="worktree" || Object.keys(t.accessSnapshot?.commands ?? {}).length>0;
  const clearGrant=(!effectiveAfter.writable && (effectiveBefore.writable || hasGrant)) ||
    (planChanged && hasGrant);
  return {adoptedFields:fields,actualWorkspace:workspace(t),effectiveBefore,effectiveAfter,
    snapshotAfter:snapshot,clearGrant,planChanged};
}
function update(api,t,change) {
  t.policy=change.snapshotAfter;
  if(change.clearGrant) {
    revokeWriteAccess(t);t.revision++;
    if(!["waiting","review","stopped","accepted"].includes(t.phase)) t.phase="paused";
    interrupt(api.db,t,"写入或方案审批策略变化，已撤销文件授权，请重新核对");
  }
  if(change.clearGrant || change.planChanged) t.planApproved=false;
  return api.save(t,"policy",{adoptedFields:change.adoptedFields,clearGrant:change.clearGrant,policy:t.policy});
}

export function preferences(api,op,input) {
  const p={...input};
  if(p.user==null && !p.id) p.user=userName();
  if(op==="policy.adopt" || op==="policy.adopt.preview") {
    const t=api.get(p.id);
    const current=resolvePolicy(api.db,t);
    const change=plan(t,current,current,keys);
    if(op==="policy.adopt.preview") return {id:t.id,rev:t.rev,expectedVersion:current.version,
      snapshot:t.policy ?? null,...change};
    must(t.rev===p.rev && p.expectedVersion===current.version,"工单或策略已变化，请重新查看");
    return api.view(update(api,t,change));
  }
  const r=policyCommand(api.db,op,p);
  if(op==="policy.show" && p.id) {
    const t=api.get(p.id);
    return {...r,rev:t.rev,effective:api.effective(t),actualWorkspace:workspace(t)};
  }
  if(op!=="policy.show") {
    for(const item of r.affected) {
      const t=api.get(item.id);
      const fields=p.scope==="ticket" ? r.changedFields.filter(k=>k!=="askGuidance") : item.tightened;
      item.liveFields=item.before.values.askGuidance!==item.after.values.askGuidance ||
        item.before.sources.askGuidance!==item.after.sources.askGuidance ? ["askGuidance"] : [];
      const change=plan(t,item.before,item.after,fields);
      Object.assign(item,change);
      if(op!=="policy.preview" && fields.length) update(api,t,change);
    }
  }
  return r;
}
