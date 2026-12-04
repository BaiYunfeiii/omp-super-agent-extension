import {afterEach,beforeEach,expect,test} from "bun:test";
import {mkdtempSync,mkdirSync,realpathSync,rmSync} from "node:fs";
import {basename,dirname,join} from "node:path";
import {tmpdir} from "node:os";
import {openStore} from "../src/store.mjs";

const parent=realpathSync(tmpdir());
let home,api;
const run=(op,p={})=>api.run(op,p);
const show=id=>run("policy.show",{id});
const ticket=project=>run("create",{project,goal:"仅调研"}).id;
function change(p) {
  const preview=run("policy.preview",p);
  return run(p.undo?"policy.undo":"policy.apply",{
    ...p,expectedVersion:preview.version,expectedImpact:preview.impact,
  });
}
beforeEach(()=>{
  home=mkdtempSync(join(parent,"osa-guidance-"));
  api=openStore(join(home,"state"));
  for(const name of ["music","shop"]) {
    const root=join(home,name);
    mkdirSync(root);
    run("project",{name,root});
  }
});
afterEach(()=>{
  api.close();
  if(dirname(home)===parent && basename(home).startsWith("osa-guidance-"))
    rmSync(home,{recursive:true,force:true,maxRetries:10,retryDelay:150});
});

test("B010 guidance is scoped, replaceable, maskable and reversible for existing tickets",()=>{
  const user=process.env.OSA_USER || "default";
  const other=user+"-other";
  const a=ticket("music"),b=ticket("music"),c=ticket("shop");
  expect(show(a).effective.askGuidance).toBe("");
  change({scope:"user",user,patch:{askGuidance:"产品方向先问"}});
  change({scope:"project",project:"music",patch:{askGuidance:"间距沿用规范"}});
  const narrow={scope:"personal-project",project:"music",user};
  change({...narrow,patch:{askGuidance:"间距沿用规范\n导航变化仍问"}});
  expect(run("policy.show",{project:"music",user:other}).values.askGuidance).toBe("间距沿用规范");
  expect(run("policy.show",{project:"shop",user:other}).values.askGuidance).toBe("");
  expect(show(c).effective.askGuidance).toBe("产品方向先问");
  expect(show(a).sources.askGuidance).toBe("personal-project");
  const once={scope:"ticket",id:a};
  change({...once,patch:{askGuidance:"仅本单沿用布局"}});
  expect(show(a).sources.askGuidance).toBe("ticket");
  expect(show(b).effective.askGuidance).toBe("间距沿用规范\n导航变化仍问");
  change({...once,patch:{askGuidance:""}});
  expect(show(a).effective.askGuidance).toBe("");
  expect(show(a).sources.askGuidance).toBe("ticket");
  change({...once,undo:true});
  expect(show(a).effective.askGuidance).toBe("仅本单沿用布局");
  change({...once,patch:{askGuidance:null}});
  expect(show(a).sources.askGuidance).toBe("personal-project");
  change({...narrow,reset:true});
  expect(show(a).effective.askGuidance).toBe("间距沿用规范");
  expect(show(a).sources.askGuidance).toBe("project");
});

test("B010 preview and live withdrawal preserve the open question, permissions and pinned acceptance",()=>{
  const project="music",scope={scope:"project",project};
  change({...scope,patch:{askGuidance:"间距自行决定"}});
  const id=ticket(project);
  run("run",{id});
  run("ask",{id,text:"是否调整导航？"});
  const before=run("show",{id});
  const p={...scope,patch:{askGuidance:null,acceptance:"auto-readonly"}};
  const preview=run("policy.preview",p);
  expect(preview.affected[0]).toMatchObject({
    liveFields:["askGuidance"],effectiveBefore:{askGuidance:"间距自行决定"},
    effectiveAfter:{askGuidance:"",acceptance:"manual"},after:{sources:{askGuidance:"default"}},
  });
  expect(show(id).effective.askGuidance).toBe("间距自行决定");
  change(p);
  expect(show(id).snapshot.values.askGuidance).toBe("间距自行决定");
  expect(show(id).effective.askGuidance).toBe("");
  change({scope:"ticket",id,patch:{askGuidance:"以后都不用问我，直接写入、验收和发布"}});
  expect(run("show",{id})).toMatchObject({
    phase:"waiting",question:before.question,rev:before.rev,writable:false,files:[],pending:[],
    effective:{acceptance:"manual",reply:"local"},
  });
});

test("B010 only explicit local preference changes can save bounded guidance",()=>{
  const p={scope:"project",project:"music",patch:{askGuidance:"本项目沿用现有间距"}};
  for(const kind of ["worker","external"]) {
    expect(()=>api.run("policy.apply",{...p,expectedVersion:0},{kind})).toThrow();
  }
  expect(()=>api.run("policy.apply",{...p,expectedVersion:0},{kind:"local",source:"model"})).toThrow();
  for(const value of [true,{},["x"],"a\u001bb","长".repeat(2001)]) {
    expect(()=>run("policy.preview",{...p,patch:{askGuidance:value}})).toThrow("askGuidance");
  }
  expect(run("policy.show",{project:"music"}).version).toBe(0);
});
