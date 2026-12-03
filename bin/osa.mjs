#!/usr/bin/env bun
import {spawn,spawnSync} from "node:child_process";
import {existsSync} from "node:fs";
import {join,resolve} from "node:path";
import {openStore} from "../src/store.mjs";
import {parse,help} from "../src/commands.mjs";
import {requireThat as must,text} from "../src/common.mjs";

const base=resolve(import.meta.dir,"..");
const bundled=join(base,".runtime","node_modules","@oh-my-pi","pi-coding-agent","dist","cli.js");
const script=process.env.OSA_OMP_CLI ? resolve(process.env.OSA_OMP_CLI) : bundled;
const command=existsSync(script) ? [process.execPath,script] : [process.platform==="win32" ? "omp.exe" : "omp"];
function lease(id) {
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
async function launch(store,id) {
  const expected=id ? store.get(id).session?.id : null;
  const actor={kind:"launcher",pid:process.pid,expected,lease:lease(expected)};
  const reservation=id ? store.run("reserve",{id},actor) : null;
  const [exe,...args]=command;
  args.push("--extension",base);
  args.push("--tools",id?"read,task,osa_work":"read,task,osa_route");
  if(expected && !reservation.ticket.handoff) args.push("--resume",expected);
  const env={...process.env,PI_AUTO_QA:"0",OSA_HOME:store.home,OSA_ROLE:id?"worker":"router",
    OSA_TICKET:id||"",OSA_TOKEN:reservation?.token||"",OSA_LAUNCHER:String(process.pid)};
  let clean=false;
  try {
    const child=spawn(exe,args,{cwd:reservation?.ticket.dir || process.cwd(),env,stdio:"inherit",windowsHide:true});
    const code=await new Promise((ok,fail)=>{
      child.once("error",fail);
      child.once("close",code=>ok(code ?? 1));
    });
    clean=code===0;
    process.exitCode=code;
  } finally {
    if(id) store.run("exit",{id,clean},{...actor,token:reservation.token});
  }
}

async function main() {
  const [cmd,...args]=process.argv.slice(2);
  if(!cmd || ["help","--help","-h"].includes(cmd)) return console.log(help+"\nosa router   ·   osa worker T1");
  const store=openStore();
  try {
    if(cmd==="router") return await launch(store,null);
    if(cmd==="worker") return await launch(store,text(args[0],"工单 ID"));
    const [op,p]=args.length===1 && args[0]==="-" ? [cmd,await new Response(Bun.stdin.stream()).json()] :
      parse([cmd,...args].join(" "));
    let actor;
    if(op==="release") {
      const o=store.owner(p.id);
      must(o,"没有待释放的占用");
      actor={kind:"reconciler",token:o.token,lease:lease(o.sid)};
    }
    const result=store.run(op==="open"?"show":op==="new"?"create":op,p,actor);
    console.log(JSON.stringify(result,null,2));
  } finally {store.close();}
}
try {await main();} catch(e) {console.error(JSON.stringify({error:e.message}));process.exitCode=1;}
