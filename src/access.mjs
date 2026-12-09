import {createHash} from "node:crypto";
import {closeSync,openSync,readSync,realpathSync,statSync} from "node:fs";
import {isAbsolute} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {directory,identity,requireThat as must,text} from "./common.mjs";

const writeModes=["readonly","files","worktree"];
export const defaultAccess=Object.freeze({
  write:"files",readRoots:Object.freeze([]),commands:Object.freeze({}),
});

function object(value) {
  return value && [Object.prototype,null].includes(Object.getPrototypeOf(value));
}
function absolute(value,label) {
  const path=text(value,label);
  must(path===value && isAbsolute(path),label+"必须是绝对路径");
  return path;
}
function digest(path) {
  const fd=openSync(path,"r");
  try {
    const hash=createHash("sha256"), buffer=Buffer.allocUnsafe(64*1024);
    let size;
    while((size=readSync(fd,buffer,0,buffer.length,null))>0) hash.update(buffer.subarray(0,size));
    return hash.digest("hex");
  } finally {closeSync(fd);}
}

function pinCommand(command) {
  must(object(command) && Object.keys(command).every(key=>["executable","args"].includes(key)) &&
    Array.isArray(command.args) && Array.from(command.args).every(arg=>typeof arg==="string" && !arg.includes("\0")),
  "验证命令只接受 executable 和固定的字符串 args");
  const executable=realpathSync.native(absolute(command.executable,"验证命令可执行文件"));
  must(statSync(executable).isFile(),"验证命令必须指向普通文件");
  return {executable,identity:identity(executable),digest:digest(executable),args:command.args.slice()};
}

export function configureAccess(patch,current=defaultAccess) {
  if(patch===null) return defaultAccess;
  must(object(patch) && Object.keys(patch).every(key=>["write","readRoots","commands"].includes(key)),
    "项目权限只接受 write、readRoots 和 commands");
  const {write=current.write,readRoots,commands}=patch;
  must(writeModes.includes(write),"写入范围须为 readonly、files 或 worktree");
  must(readRoots===undefined || Array.isArray(readRoots),"只读资料目录须为绝对路径数组");
  must(commands===undefined || object(commands),"验证命令须为命名配置对象");
  const roots=readRoots===undefined ? current.readRoots : Array.from(new Set(
    Array.from(readRoots,path=>directory(absolute(path,"只读资料目录")))
  )).map(path=>({path,identity:identity(path)}));
  const checks=commands===undefined ? current.commands : Object.fromEntries(Object.entries(commands).map(([name,command])=>{
    must(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name) && !Object.hasOwn(Object.prototype,name),"无效的验证命令名称");
    return [name,pinCommand(command)];
  }));
  return {write,readRoots:roots,commands:checks};
}

// Match the pinned identity as well as the address. Replacing a capability is
// a revocation followed by a grant for future tickets, even at the same path.
export function limitAccess(snapshot=defaultAccess,current=defaultAccess) {
  return {
    write:writeModes[Math.min(writeModes.indexOf(snapshot.write),writeModes.indexOf(current.write))],
    readRoots:snapshot.readRoots.filter(root=>current.readRoots.some(other=>isDeepStrictEqual(root,other))),
    commands:Object.fromEntries(Object.entries(snapshot.commands).filter(([name,command])=>
      Object.hasOwn(current.commands,name) && isDeepStrictEqual(command,current.commands[name]))),
  };
}

export function validReadRoot(root) {
  try {return directory(root.path)===root.path && identity(root.path)===root.identity;}
  catch {return false;}
}

export function verifyCommand(command) {
  const executable=absolute(command?.executable,"验证命令可执行文件");
  must(realpathSync.native(executable)===executable && statSync(executable).isFile() &&
    identity(executable)===command.identity && digest(executable)===command.digest,
  "验证命令文件已变化，请重新配置并在本工单明确采用");
  return executable;
}
