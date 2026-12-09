import {expect,test} from "bun:test";
import {join,dirname,basename} from "node:path";
import {mkdirSync,mkdtempSync,rmSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {openStore} from "../src/store.mjs";
import {parse} from "../src/commands.mjs";

test("operator text preserves internal spaces and line breaks; missing text stays empty",()=>{
  expect(parse("answer T1 Q2  选择 A  保留\n第二行")[1].text).toBe("选择 A  保留\n第二行");
  expect(parse("new project")[1].goal).toBe("");
});

test("run accepts an existing ticket or opens and queues a research request",()=>{
  expect(parse("run T2")).toEqual(["run",{id:"T2"}]);
  expect(parse('run {"id":"T2"}')).toEqual(["run",{id:"T2"}]);
  const request=["delegate",{project:"music",request:"比较两个方案\n需要时做 PoC"}];
  expect(parse("run music 比较两个方案\n需要时做 PoC")).toEqual(request);
  expect(()=>parse("delegate music 比较两个方案")).toThrow("/osa run");
  expect(()=>parse('delegate {"project":"music","request":"比较两个方案"}')).toThrow("/osa run");
});

test("project guidance is pinned, plan approval is revision-bound and new feedback retires it",()=>{
  const root=mkdtempSync(join(tmpdir(),"osa-plan-"));
  const api=openStore(join(root,"state"));
  try {
    const dir=join(root,"work");mkdirSync(dir);
    const {run}=api;
    run("project",{name:"music",root:dir});
    run("project.settings",{project:"music",guide:"仅本地验收"});
    const change={scope:"project",project:"music",patch:{autonomy:"plan"}};
    const preview=run("policy.preview",change);
    run("policy.apply",{...change,expectedVersion:preview.version});
    const {id}=run("create",{project:"music",goal:"演练"});
    run("project.settings",{project:"music",guide:"新单先给草稿"});
    run("grant",{id,path:"result.txt"});
    const {token}=run("reserve",{id},{kind:"launcher",pid:process.pid});
    const actor={kind:"worker",sid:"fixture",file:join(root,"session"),pid:process.pid,launcher:process.pid,token,cwd:dir};
    run("bind",{id},{...actor,kind:"launch-child"});
    run("run",{id});
    expect(run("claim",{id},actor).guide).toBe("仅本地验收");
    const write=()=>run("write",{id,path:"result.txt",content:"sample"},actor);
    const {rev}=run("progress",{id,text:"先做本地样稿"},actor);
    expect(write).toThrow();
    expect(()=>run("approve-plan",{id,rev:rev-1})).toThrow();
    run("approve-plan",{id,rev});
    write();
    expect(readFileSync(join(dir,"result.txt"),"utf8")).toBe("sample");
    run("feedback",{id,text:"修改要求"});
    expect(run("show",{id}).planApproved).toBe(false);
    expect(write).toThrow();
  } finally {
    api.close();
    if(dirname(root)===tmpdir() && basename(root).startsWith("osa-plan-"))
      rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
});
