import {spawnSync} from "node:child_process";

export function sessionLease(command,id) {
  if(!id) return "free";
  const [exe,...args]=command;
  const r=spawnSync(exe,[...args,"session","lease","--json","--",id],{encoding:"utf8",windowsHide:true,timeout:15000});
  if(r.status!==0) return "unknown";
  try {
    const v=JSON.parse(r.stdout);
    if(!Array.isArray(v.held)||!Array.isArray(v.unknown)) return "unknown";
    return v.held.includes(id) ? "held" : v.unknown.includes(id) ? "unknown" : "free";
  } catch { return "unknown"; }
}
