import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync,
  readdirSync, realpathSync, writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

const hash = value => createHash("sha256").update(value).digest("hex");
const canonical = path => realpathSync.native(resolve(path));
const same = (a, b) => relative(a, b) === "";
const identity = s => [s.dev, s.ino, s.birthtimeNs].join(":");
function directoryId(dir) {
  const s = lstatSync(dir, {bigint:true});
  if (!s.isDirectory() || !same(canonical(dir), dir)) throw Error("目录被替换或重定向：" + dir);
  return identity(s);
}

// Ignore ambient Git worktree/index selection. Never fetch missing objects to prepare a delivery.
function git(dir, ...args) {
  const env = {...process.env, LC_ALL:"C", GIT_OPTIONAL_LOCKS:"0", GIT_TERMINAL_PROMPT:"0", GIT_NO_LAZY_FETCH:"1"};
  for (const key of ["GIT_DIR","GIT_WORK_TREE","GIT_COMMON_DIR","GIT_INDEX_FILE","GIT_PREFIX",
    "GIT_OBJECT_DIRECTORY","GIT_ALTERNATE_OBJECT_DIRECTORIES"]) delete env[key];
  const r = spawnSync("git", ["--no-pager", ...args], {
    cwd:dir, env, windowsHide:true, maxBuffer:32*1024*1024, timeout:60_000,
  });
  if (r.error) throw r.error;
  const error = r.stderr.toString().trim();
  if (r.status !== 0 || (args[0] === "rev-parse" && /ambiguous/i.test(error)))
    throw Error("Git " + args[0] + " 失败，请核对基线、分支与目录。" + error);
  return new TextDecoder("utf-8", {fatal:true}).decode(r.stdout).replace(/\r?\n$/, "");
}

export function isGit(dir) {
  for (let at=dir;; at=dirname(at)) {
    if (existsSync(join(at,".git"))) return true;
    if (dirname(at) === at) break;
  }
  if (existsSync(join(dir,"HEAD")) && existsSync(join(dir,"objects"))) throw Error("不能在裸仓库工作");
  return false;
}
function gitInfo(dir, allowSubdir=false) {
  const paths = git(dir,"rev-parse","--path-format=absolute","--show-toplevel","--git-common-dir","--absolute-git-dir")
    .split(/\r?\n/);
  if (paths.length!==3 || (!allowSubdir && !same(canonical(paths[0]),dir)))
    throw Error("请登记 Git 工作树根目录");
  const common = canonical(paths[1]), gitDir = canonical(paths[2]);
  const ref = git(dir,"symbolic-ref","HEAD");
  if (!ref.startsWith("refs/heads/")) throw Error("需要可识别的本地分支");
  return {common, gitDir, gitRoot:canonical(paths[0]), branch:ref.slice(11)};
}
function commit(dir, ref) {
  if (typeof ref !== "string" || !ref.trim() || ref.startsWith("-")) throw Error("请指定明确的 Git 基线");
  return git(dir,"rev-parse","--verify","--end-of-options",ref+"^{commit}");
}

// Keep a small immutable receipt outside the worktree. A failed or interrupted creation
// leaves the directory reserved for inspection. Never adopt, reset or prune an unknown tree.
export function prepareWorkspace({root, mode="worktree", base, branchPrefix="codex/", home, id}) {
  if (typeof id!=="string" || !/^T[1-9]\d*$/.test(id) || !["existing","worktree","research"].includes(mode))
    throw Error("无效工单号或目录模式");
  root = canonical(root);
  const rootId = directoryId(root);
  mkdirSync(home,{recursive:true});
  const store = join(canonical(home),"workspaces");
  mkdirSync(store,{recursive:true});
  directoryId(store);
  const slot = join(store,id), receipt = join(slot,"workspace.json");
  const dir = mode === "existing" ? root : join(slot,"tree");
  const request = {id,root,rootId,mode,dir,baseRef:base ?? null,branchPrefix};
  if (existsSync(slot)) {
    directoryId(slot);
    if (!existsSync(receipt)) throw Error("目录准备中或上次准备中断，请核对 " + slot);
    if (!lstatSync(receipt).isFile()) throw Error("工作目录回执异常，请核对 " + receipt);
    const ws = JSON.parse(readFileSync(receipt,"utf8"));
    if (Object.keys(request).some(k => ws[k] !== request[k])) throw Error("已有工单的目录或基线参数不匹配");
    verifyWorkspace(ws);
    return ws;
  }

  const tracked = mode !== "research" && isGit(root);
  if (mode === "worktree" && !tracked) throw Error("隔离工作树需要 Git 仓库，请选择 existing 或 research");
  if (!tracked && base != null) throw Error("非 Git 工作目录不接受 Git 基线");
  const source = tracked ? gitInfo(root,mode==="existing") : null;
  const sha = tracked ? commit(root, base ?? "HEAD") : null;
  const dirty = tracked && !!git(root,"status","--porcelain=v1","-z","--untracked-files=normal","--",".");
  if (mode === "worktree" && dirty && base == null)
    throw Error("项目有未提交内容。新工作树只包含已提交基线，请明确指定 base 或选择现有目录");
  if (mode === "existing" && tracked) git(root,"merge-base","--is-ancestor",sha,"HEAD");
  const branch = mode === "worktree" ? branchPrefix + id : source?.branch ?? null;
  if (mode === "worktree") {
    git(root,"check-ref-format","--branch",branch);
    if (git(root,"branch","--list",branch)) throw Error("目标分支已存在，保留现场：" + branch);
  }
  mkdirSync(slot);
  if (mode === "research") mkdirSync(dir);
  if (mode === "worktree") git(root,"worktree","add","--no-track","-b",branch,"--",dir,sha);
  const active = mode==="worktree" ? gitInfo(dir) : source;
  const ws = {...request, dirId:directoryId(dir), base:sha, branch, initialDirty:dirty,
    common:source?.common ?? null, gitDir:active?.gitDir ?? null, gitRoot:active?.gitRoot ?? null};
  verifyWorkspace(ws);
  writeFileSync(receipt,JSON.stringify(ws)+"\n",{flag:"wx",mode:0o600});
  return ws;
}

export function verifyWorkspace(ws) {
  if (directoryId(ws.root)!==ws.rootId || directoryId(ws.dir)!==ws.dirId)
    throw Error("项目或工作目录身份变化，请暂停核对");
  if (!!ws.base !== isGit(ws.dir)) throw Error("工作目录的 Git 归属变化，请暂停核对");
  if (!ws.base) return;
  const info = gitInfo(ws.dir,ws.mode==="existing");
  if (!same(info.common,ws.common) || !same(info.gitDir,ws.gitDir) ||
      !same(info.gitRoot,ws.gitRoot) || info.branch!==ws.branch)
    throw Error("Git 仓库、工作树或分支变化，请暂停核对");
  if (ws.mode==="worktree" && !same(canonical(git(ws.root,"rev-parse","--path-format=absolute","--git-common-dir")),ws.common))
    throw Error("原项目的 Git 仓库已变化，请暂停核对");
  git(ws.dir,"merge-base","--is-ancestor",ws.base,"HEAD");
}

function fileName(name) {
  if (typeof name !== "string" || isAbsolute(name) || /[:\0]/.test(name)) throw Error("需要工作目录内相对文件名");
  const parts = (process.platform==="win32" ? name.replaceAll("\\","/") : name).split("/");
  if (parts.some(p => !p || p==="." || p===".." || p.toLowerCase()===".git"))
    throw Error("无效的交付路径：" + name);
  return parts.join("/");
}
function researchFiles(dir, prefix="") {
  const result = [];
  directoryId(join(dir,prefix));
  for (const item of readdirSync(join(dir,prefix),{withFileTypes:true})) {
    const name = fileName(prefix+item.name);
    if (item.isDirectory()) result.push(...researchFiles(dir,name+"/"));
    else result.push(name);
  }
  return result;
}
const nul = text => text ? text.slice(0,-1).split("\0") : [];
function gitSnapshot(ws) {
  const run = (...args) => git(ws.dir,...args);
  const head = commit(ws.dir,"HEAD");
  const index = run("ls-files","--stage","-z","--",".");
  const tracked = nul(index).map(row => {
    const [mode,,stage] = row.split("\t",1)[0].split(" ");
    if (stage!=="0" || mode==="160000") throw Error("请先核对未解决的冲突或子模块");
    return row.slice(row.indexOf("\t")+1);
  });
  const changed = (...refs) => nul(run("diff","--relative","--name-only","-z","--no-renames","--no-ext-diff",
    "--no-textconv",...refs,"--","."));
  return {
    head, index:hash(index), tracked,
    committed:changed(ws.base,head), staged:changed("--cached",head), unstaged:changed(),
    untracked:nul(run("ls-files","--others","--exclude-standard","-z","--",".")),
  };
}

const stamp = s => [identity(s),s.size,s.mode,s.mtimeNs,s.ctimeNs].join(":");
function inspect(dir,name) {
  let path = dir, s;
  for (const part of fileName(name).split("/")) {
    path = join(path,part);
    s = lstatSync(path,{bigint:true,throwIfNoEntry:false});
    if (!s) return null;
    if (s.isSymbolicLink()) throw Error("不能核对链接，请提供普通文件：" + name);
  }
  if (!s.isFile()) throw Error("交付项必须是普通文件：" + name);
  return s;
}

// Hash bytes too. Git alone can normalize line endings or hide worktree changes.
function evidence(ws,files,snapshot) {
  const tracked = new Set(snapshot?.tracked ?? []);
  const names = new Set([...files,...tracked,...(snapshot?.untracked ?? [])]);
  const hashFiles = createHash("sha256"), stamps = new Map(), buf = Buffer.allocUnsafe(65536);
  for (const name of [...names].sort()) {
    const s = inspect(ws.dir,name);
    stamps.set(name,s && stamp(s));
    if (!s) {
      if (!tracked.has(name) || files.includes(name)) throw Error("交付文件缺失：" + name);
      hashFiles.update(JSON.stringify([name,null]));
      continue;
    }
    const fd = openSync(join(ws.dir,name),"r"), h = createHash("sha256");
    try {
      if (stamp(fstatSync(fd,{bigint:true}))!==stamp(s)) throw Error("文件变化：" + name);
      for (let n; (n=readSync(fd,buf,0,buf.length,null))>0;) h.update(buf.subarray(0,n));
    } finally { closeSync(fd); }
    hashFiles.update(JSON.stringify([name,Number(s.mode),h.digest("hex")]));
  }
  for (const [name,prior] of stamps) {
    const s = inspect(ws.dir,name);
    if ((s && stamp(s))!==prior) throw Error("核对期间文件变化，请重试：" + name);
  }
  return {count:names.size, content:hashFiles.digest("hex")};
}

function describe(title,names) {
  const sample = names.slice(0,5).map(n=>JSON.stringify(n)).join(", ");
  return title+" "+names.length+(sample ? " "+sample+(names.length>5?" …":"") : "");
}

export function captureDelivery(ws, files=[]) {
  verifyWorkspace(ws);
  if (!Array.isArray(files)) throw Error("files 必须是相对文件名数组");
  files = [...new Set(files.map(fileName))].sort();
  const snapshot = ws.base ? gitSnapshot(ws) : null;
  const paths = () => ws.mode==="research" ? [...new Set([...files,...researchFiles(ws.dir)])].sort() : files;
  const names = paths();
  const proof = evidence(ws,names,snapshot);
  verifyWorkspace(ws);
  if (JSON.stringify(names)!==JSON.stringify(paths()) ||
      (snapshot && JSON.stringify(snapshot)!==JSON.stringify(gitSnapshot(ws))))
    throw Error("核对期间工作目录发生变化，请重试");
  const head = snapshot?.head ?? null;
  const digest = hash(JSON.stringify({id:ws.id,dirId:ws.dirId,base:ws.base,branch:ws.branch,head,
    files,index:snapshot?.index,proof}));
  const summary = snapshot ? [
    ws.branch+" · "+ws.base+" → "+head,
    "核对目录 "+ws.dir,
    describe("已提交净变动",snapshot.committed),describe("已暂存",snapshot.staged),
    describe("未暂存",snapshot.unstaged),describe("未跟踪",snapshot.untracked),describe("显式文件",files),
    ...(ws.initialDirty && ws.mode==="existing" ? ["登记时已有未提交内容，差异包括原有工作"] : []),
  ].join("\n") : describe(ws.mode==="research" ? "成果目录文件" : "显式文件",names);
  return {digest,summary,files,head,...proof};
}
