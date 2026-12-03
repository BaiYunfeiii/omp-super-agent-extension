import { homedir } from "node:os";
import { realpathSync, statSync } from "node:fs";
import { join, relative, resolve, isAbsolute, sep } from "node:path";

export function requireThat(ok, reason) {
  if (!ok) throw Error(reason);
}
export function text(value, name, limit=16000) {
  requireThat(typeof value==="string" && value.trim() && value.length<=limit && !value.includes("\0"), "请提供有效的 "+name);
  return value.trim();
}
export const dataHome = () => resolve(process.env.OSA_HOME || join(homedir(),".omp-super-agent"));
export const now = () => new Date().toISOString();
export function directory(path) {
  const dir = realpathSync.native(text(path,"目录"));
  requireThat(statSync(dir).isDirectory(),"需要已有目录");
  return dir;
}
export function identity(dir) {
  const s = statSync(dir,{bigint:true});
  return String(s.dev)+":"+String(s.ino);
}
export function inside(parent,child) {
  const rel = relative(parent,child);
  return rel!==".." && !rel.startsWith(".."+sep) && !isAbsolute(rel);
}
export function alive(pid) {
  if (!Number.isInteger(pid) || pid<=0) return null;
  try { process.kill(pid,0); return true; }
  catch (e) { return e.code==="ESRCH" ? false : null; }
}
export function checkDir(t) {
  requireThat(directory(t.dir)===t.dir && identity(t.dir)===t.dirIdentity,"目录身份变化，请先核对原项目和成果");
}
export const local = {kind:"local",source:"cli",actor:"operator"};
