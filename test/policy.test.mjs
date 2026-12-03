import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { defaults, initPolicy, policyCommand, resolvePolicy } from "../src/policy.mjs";

let db;
beforeEach(() => {
  db = new Database(":memory:", {strict:true});
  db.exec("CREATE TABLE tickets(id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  initPolicy(db);
});
afterEach(() => db.close());
const run = (op,p) => db.transaction(() => policyCommand(db,"policy."+op,p)).immediate();
const show = p => run("show",p);
function apply(p) {
  const {version,impact} = run("preview",p);
  return run(p.undo ? "undo" : "apply",{...p,expectedVersion:version,expectedImpact:impact});
}
function ticket(id,user,project) {
  const context = {id,user,project};
  const data = {...context,phase:"waiting",rev:1,policy:resolvePolicy(db,context)};
  db.query("INSERT INTO tickets VALUES (?,?)").run(id,JSON.stringify(data));
  return data;
}

test("S1 project workspaces differ; readonly caps survive a more specific preference", () => {
  expect(show().values).toEqual(defaults);
  for (const [project,workspace] of [["solo","current"],["team","worktree"],["notes","research"]]) {
    apply({scope:"project",project,patch:{workspace}});
    expect(show({project}).values.workspace).toBe(workspace);
  }
  apply({scope:"project",project:"notes",patch:{workspace:"readonly",reply:"local"}});
  const t = ticket("T1","alice","notes");
  apply({scope:"ticket",id:t.id,patch:{writable:true,reply:"origin"}});
  const live = show({id:t.id});
  expect(live.values).toMatchObject({writable:false,reply:"local"});
  expect(live.sources).toMatchObject({writable:"project",reply:"project"});
  expect(live.layers.at(-1).overrides).toEqual({writable:true,reply:"origin"});
  expect(show({project:"solo"}).values.writable).toBe(true);
});

test("S2 five layers, two users, one ticket, field inheritance and scope reset", () => {
  apply({scope:"user",user:"a",patch:{notify:"progress",split:"together"}});
  apply({scope:"project",project:"x",patch:{notify:"blocked"}});
  const a = ticket("A","a","x"), b = ticket("B","b","x");
  ticket("C","a","x");
  const patch = {scope:"personal-project",user:"a",project:"x",patch:{notify:"important"}};
  const preview = run("preview",patch);
  expect(preview.affected.map(t=>t.id)).toEqual(["A","C"]);
  expect(show({id:a.id}).values.notify).toBe("blocked");
  expect(apply(patch).version).toBe(preview.version+1);
  expect(show({id:b.id}).sources.notify).toBe("project");
  expect(show({id:a.id}).sources).toMatchObject({notify:"personal-project",split:"user",reply:"default"});
  apply({scope:"ticket",id:a.id,patch:{notify:"progress",split:"independent"}});
  expect(show({id:"C"}).values.notify).toBe("important");
  expect(show({id:a.id}).sources.notify).toBe("ticket");
  apply({scope:"ticket",id:a.id,patch:{notify:null}});
  expect(show({id:a.id}).sources).toMatchObject({notify:"personal-project",split:"ticket"});
  apply({scope:"ticket",id:a.id,reset:true});
  expect(show({id:a.id}).sources.split).toBe("user");
  expect(show({user:"a",project:"y"}).values.notify).toBe("progress");
  expect(() => show({id:a.id,user:"b"})).toThrow("不匹配");
});

test("S3 preview identifies live restrictions and preserves the original ticket snapshot", () => {
  apply({scope:"project",project:"x",patch:{reply:"origin"}});
  const a = ticket("A","a","x");
  ticket("B","a","y");
  const change = {scope:"project",project:"x",patch:{
    reply:"local",writable:false,acceptance:"auto-readonly",proactive:"off",
  }};
  const preview = run("preview",change);
  expect(preview.affected).toHaveLength(1);
  expect(preview.affected[0]).toMatchObject({id:"A",phase:"waiting",rev:1,tightened:["writable","reply"]});
  const updated = apply(change);
  expect(updated.after).toEqual(preview.after);
  expect(show({id:"A"}).snapshot).toEqual(a.policy);
  expect(show({id:"A"}).snapshot.values.acceptance).toBe("manual");
  expect(resolvePolicy(db,a).values.writable).toBe(false);
  expect(show({id:"B"}).values.writable).toBe(true);
  expect(apply({scope:"project",project:"x",undo:true}).affected[0].tightened).toEqual([]);
});

test("undo walks the selected layer only; no-op and failed writes preserve revisions", () => {
  const scope = {scope:"project",project:"x"};
  apply({...scope,patch:{autonomy:"plan"}});
  const second = apply({...scope,patch:{wake:"explicit"}});
  expect(apply({...scope,patch:{wake:"explicit"}}).version).toBe(second.version);
  apply({scope:"user",patch:{split:"together"}});
  expect(apply({...scope,undo:true}).after.values).toMatchObject({autonomy:"plan",wake:"manual",split:"together"});
  expect(apply({...scope,undo:true}).after.values.autonomy).toBe("authorized");
  expect(() => apply({...scope,undo:true})).toThrow("没有可以撤销");
  initPolicy(db);
  const v = show().version;
  for (const patch of [{typo:true},{constructor:"bad"},{writable:"false"},{notify:"often"},{}]) {
    expect(() => apply({...scope,patch})).toThrow();
  }
  expect(() => apply({...scope,patch:{notify:"progress"},reset:true})).toThrow();
  expect(() => apply({scope:"ticket",id:"absent",reset:true})).toThrow();
  expect(() => run("apply",{...scope,patch:{wake:"manual"}})).toThrow("版本冲突");
  expect(show().version).toBe(v);
});

test("preview races detect policy changes and newly affected tickets; outer rollback is atomic", () => {
  const p = {scope:"project",project:"x",patch:{notify:"progress"}};
  const preview = run("preview",p);
  const guarded = {...p,expectedVersion:preview.version,expectedImpact:preview.impact};
  ticket("A","a","x");
  expect(() => run("apply",guarded)).toThrow("影响范围");
  expect(() => db.transaction(() => {
    policyCommand(db,"policy.apply",{...p,expectedVersion:preview.version});
    throw Error("simulated live update failure");
  }).immediate()).toThrow("simulated");
  expect(show().version).toBe(preview.version);
  apply(p);
  expect(() => run("apply",guarded)).toThrow("版本冲突");
});
