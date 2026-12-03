import { test, expect, afterEach } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { prepareWorkspace, verifyWorkspace, captureDelivery } from "../src/workspace.mjs";

const parent = realpathSync.native(resolve(tmpdir()));
const roots = [];
afterEach(() => {
  while (roots.length) {
    const path = roots.pop();
    if (dirname(path)!==parent || !basename(path).startsWith("osa-workspace-")) throw Error(path);
    rmSync(path,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});
const git = (cwd,...args) => execFileSync("git",args,{
  cwd, windowsHide:true, encoding:"utf8", stdio:["ignore","pipe","pipe"],
  env:{...process.env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:join(cwd,"absent-config")},
}).trim();
const put = (dir,name,content) => writeFileSync(join(dir,name),content);
function fixture(withGit=true) {
  const tmp = mkdtempSync(join(parent,"osa-workspace-"));
  roots.push(tmp);
  const root = join(tmp,"项目 space"), home = join(tmp,"state");
  mkdirSync(root);
  if (withGit) {
    git(root,"init","-b","main");
    git(root,"config","user.name","Fixture");
    git(root,"config","user.email","fixture@example.invalid");
    git(root,"config","commit.gpgsign","false");
    git(root,"config","core.hooksPath",join(tmp,"no-hooks"));
    git(root,"config","core.autocrlf","false");
    put(root,"page.txt","initial\n");
    put(root,".gitignore","ignored.bin\n");
    git(root,"add",".");
    git(root,"commit","-m","initial");
  }
  return {root,home,id:"T1"};
}

test("personal trunk preserves old edits, detects staged, unstaged, untracked and committed changes", () => {
  const args = {...fixture(),mode:"existing"};
  const {root} = args;
  put(root,"page.txt","already dirty");
  const ws = prepareWorkspace(args);
  expect(ws.dir).toBe(root);
  expect(ws.initialDirty).toBe(true);
  expect(readFileSync(join(root,"page.txt"),"utf8")).toBe("already dirty");
  const first = captureDelivery(ws);
  expect(first.summary).toContain("原有工作");
  git(root,"add","page.txt");
  const staged = captureDelivery(ws);
  expect(staged.digest).not.toBe(first.digest);
  expect(staged.summary).toContain("已暂存 1");
  put(root,"page.txt","unstaged");
  const unstaged = captureDelivery(ws);
  expect(unstaged.digest).not.toBe(staged.digest);
  expect(unstaged.summary).toContain("未暂存 1");
  put(root,"新文件.bin",Buffer.from([0,255,1]));
  const extra = captureDelivery(ws);
  expect(extra.summary).toContain("新文件.bin");
  expect(extra.digest).not.toBe(unstaged.digest);
  put(root,"新文件.bin",Buffer.from([0,255,2]));
  expect(captureDelivery(ws).digest).not.toBe(extra.digest);
  git(root,"add",".");
  git(root,"commit","-m","local only");
  expect(prepareWorkspace(args)).toEqual(ws);
  const delivery = captureDelivery(JSON.parse(JSON.stringify(ws)));
  expect(delivery.head).toBe(git(root,"rev-parse","HEAD"));
  expect(delivery.head).not.toBe(ws.base);
  expect(delivery.summary).toContain("已提交净变动 2");
  expect(delivery.digest).toBe(captureDelivery(ws,delivery.files).digest);
  put(root,"ignored.bin","one");
  expect(captureDelivery(ws).digest).toBe(delivery.digest);
  const explicit = captureDelivery(ws,["ignored.bin"]);
  put(root,"ignored.bin","two");
  expect(captureDelivery(ws,explicit.files).digest).not.toBe(explicit.digest);
  unlinkSync(join(root,"page.txt"));
  expect(captureDelivery(ws).digest).not.toBe(delivery.digest);
},120_000);

test("team worktree pins original SHA on retry and preserves main, uncommitted work and old branches", () => {
  const args = {...fixture(),branchPrefix:"team/"};
  const ws = prepareWorkspace(args);
  expect(ws.mode).toBe("worktree");
  expect(git(ws.dir,"branch","--show-current")).toBe("team/T1");
  expect(git(ws.dir,"rev-parse","HEAD")).toBe(ws.base);
  put(ws.dir,"page.txt","isolated\n");
  expect(readFileSync(join(args.root,"page.txt"),"utf8")).toBe("initial\n");
  put(args.root,"page.txt","main moved");
  git(args.root,"commit","-am","move main");
  expect(prepareWorkspace(args)).toEqual(ws);
  expect(readFileSync(join(ws.dir,"page.txt"),"utf8")).toBe("isolated\n");
  expect(() => prepareWorkspace({...args,base:"main"})).toThrow("不匹配");
  git(args.root,"branch","team/T2");
  expect(() => prepareWorkspace({...args,id:"T2"})).toThrow("已存在");
  git(ws.dir,"switch","-c","other");
  expect(() => verifyWorkspace(ws)).toThrow("分支");
  expect(() => prepareWorkspace(args)).toThrow("分支");
},120_000);

test("ambiguous baseline, invalid branch and worktree conflicts fail without modifying user files", () => {
  const args = fixture();
  put(args.root,"page.txt","unsaved");
  expect(() => prepareWorkspace(args)).toThrow("未提交");
  expect(() => prepareWorkspace({...args,base:"missing-ref"})).toThrow();
  expect(() => prepareWorkspace({...args,base:"HEAD",branchPrefix:"bad name/"})).toThrow();
  const ws = prepareWorkspace({...args,base:"HEAD"});
  expect(readFileSync(join(ws.dir,"page.txt"),"utf8")).toBe("initial\n");
  expect(readFileSync(join(args.root,"page.txt"),"utf8")).toBe("unsaved");
  expect(() => prepareWorkspace({...args,id:"../other"})).toThrow();
  const reserved = join(args.home,"workspaces","T2");
  mkdirSync(reserved);
  expect(() => prepareWorkspace({...args,id:"T2",base:"HEAD"})).toThrow("中断");
},120_000);

test("research captures added and edited output, rejects directory replacement and missing results", () => {
  const args = {...fixture(false),mode:"research"};
  const ws = prepareWorkspace(args);
  expect(ws.base).toBeNull();
  put(ws.dir,"report.md","first");
  const first = captureDelivery(ws);
  put(ws.dir,"report.md","other");
  const second = captureDelivery(ws,first.files);
  expect(second.digest).not.toBe(first.digest);
  mkdirSync(join(ws.dir,"notes"));
  put(ws.dir,"notes/data.bin","more");
  expect(captureDelivery(ws,second.files).digest).not.toBe(second.digest);
  expect(() => captureDelivery(ws,["missing.md"])).toThrow("缺失");
  expect(() => captureDelivery(ws,["../workspace.json"])).toThrow();
  expect(() => captureDelivery(ws,[join(ws.dir,"report.md")])).toThrow();
  renameSync(ws.dir,join(dirname(ws.dir),"saved"));
  expect(() => prepareWorkspace(args)).toThrow();
  expect(existsSync(ws.dir)).toBe(false);
  mkdirSync(ws.dir);
  expect(() => verifyWorkspace(ws)).toThrow("身份变化");
});

test("non-Git existing directory checks selected files only", () => {
  const args = {...fixture(false),mode:"existing"};
  const ws = prepareWorkspace(args);
  put(ws.dir,"report.md","a");
  const first = captureDelivery(ws,["report.md"]);
  put(ws.dir,"other","unrelated");
  expect(captureDelivery(ws,first.files).digest).toBe(first.digest);
  put(ws.dir,"report.md","b");
  expect(captureDelivery(ws,first.files).digest).not.toBe(first.digest);
});

// Windows sandbox profiles may deny even creation of a temporary junction.
test.skipIf(process.platform==="win32" && process.env.OSA_TEST_LINKS!=="1")("rejects links outside the delivery directory", () => {
  const args = {...fixture(false),mode:"existing"};
  const ws = prepareWorkspace(args);
  const link = join(ws.dir,"linked");
  symlinkSync(args.home,link,process.platform==="win32" ? "junction" : "dir");
  try {
    expect(() => captureDelivery(ws,["linked/workspaces/T1/workspace.json"])).toThrow("链接");
  } finally { unlinkSync(link); }
});

test("rejects real unresolved Git merge conflicts", () => {
  const args = {...fixture(),mode:"existing"};
  const ws = prepareWorkspace(args);
  git(ws.dir,"switch","-c","other");
  put(ws.dir,"page.txt","one\n");
  git(ws.dir,"commit","-am","other");
  git(ws.dir,"switch","main");
  put(ws.dir,"page.txt","two\n");
  git(ws.dir,"commit","-am","main");
  expect(() => git(ws.dir,"merge","--no-edit","other")).toThrow();
  expect(git(ws.dir,"ls-files","--unmerged")).toContain("page.txt");
  expect(() => captureDelivery(ws)).toThrow("冲突");
},120_000);

test("existing Git subdirectory scopes file evidence but retains repository HEAD and branch", () => {
  const args = fixture();
  const sub = join(args.root,"docs");
  mkdirSync(sub);
  put(sub,"intro.md","first");
  git(args.root,"add","docs");
  git(args.root,"commit","-m","docs baseline");
  const ws = prepareWorkspace({...args,mode:"existing",root:sub});
  expect(ws.gitRoot).toBe(args.root);
  const before = captureDelivery(ws);
  expect(before.count).toBe(1);
  put(args.root,"page.txt","outside");
  put(args.root,"elsewhere.txt","outside");
  git(args.root,"add","page.txt");
  expect(captureDelivery(ws).digest).toBe(before.digest);
  put(sub,"intro.md","second");
  put(sub,"new.md","draft");
  const changed = captureDelivery(ws);
  expect(changed.digest).not.toBe(before.digest);
  expect(changed.summary).toContain("intro.md");
  expect(changed.summary).toContain("new.md");
  expect(changed.summary).not.toContain("page.txt");
  expect(() => captureDelivery(ws,["../page.txt"])).toThrow();
  git(args.root,"commit","-m","outside movement");
  const moved = captureDelivery(ws);
  expect(moved.digest).not.toBe(changed.digest);
  expect(moved.summary).toContain("已提交净变动 0");
  git(args.root,"switch","-c","another");
  expect(() => verifyWorkspace(ws)).toThrow("分支");
},120_000);
