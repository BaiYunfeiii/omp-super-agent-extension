import {openStore} from "./src/store.mjs";
import {parse,format,help} from "./src/commands.mjs";
import {realpathSync} from "node:fs";
import {resolve} from "node:path";
import {inside} from "./src/common.mjs";

export default function superAgent(pi) {
  const worker=process.env.OSA_ROLE==="worker";
  const ticket=process.env.OSA_TICKET;
  let router=process.env.OSA_ROLE==="router", store, timer, bound, last="";
  const state=()=>store ??= openStore();
  const sid=ctx=>ctx.sessionManager.getSessionId();
  const main=ctx=>ctx.agent.kind==="main";
  const actor=ctx=>({kind:"worker",token:process.env.OSA_TOKEN,sid:sid(ctx),pid:process.pid,
    launcher:Number(process.env.OSA_LAUNCHER),file:ctx.sessionManager.getSessionFile(),cwd:ctx.cwd});
  const say=content=>pi.sendMessage({customType:"osa",content,display:true},{triggerTurn:false});
  function render(ctx) {
    if(!main(ctx) || (!worker && !router)) return;
    try {
      const rows=worker ? [state().run("pulse",{id:ticket},actor(ctx))] : state().run("list");
      const lines=rows.map(t=>t.id+" "+t.project+" · "+t.phase+" / "+t.presence+" · "+t.goal.slice(0,42));
      const label=(worker?"Worker "+ticket:"Router")+" · "+rows.length+" 张";
      if(last!==JSON.stringify(lines)) {
        ctx.ui.setStatus("osa",label);
        ctx.ui.setWidget("osa",[label,...lines.slice(0,6)]);
        last=JSON.stringify(lines);
      }
    } catch(e) {
      ctx.ui.setStatus("osa","暂停 · "+e.message);
      ctx.ui.setWidget("osa",["已暂停 · "+e.message+"。请核对工单或退出此终端。"]);
      last="";
    }
  }
  function start(ctx) {
    if(!main(ctx)) return;
    timer?.(); last="";
    if(worker && !bound) {
      const a=actor(ctx);
      state().run("bind",{id:ticket},{...a,kind:"launch-child"});
      bound=a.sid;
    }
    if(worker || router) {
      render(ctx);
      const handle=ctx.setInterval(()=>render(ctx),1200);
      timer=()=>ctx.clearTimer(handle);
    }
  }
  pi.on("session_start",(_,ctx)=>start(ctx));
  pi.on("session_before_switch",(_,ctx)=>{
    if(worker && main(ctx)) {
      ctx.ui.notify("此终端绑定 "+ticket+"。请退出后在独立终端打开其他会话。","warning");
      return {cancel:true};
    }
  });
  pi.on("session_switch",(_,ctx)=>{
    if(!main(ctx)) return;
    if(!worker) {
      router=false;
      ctx.ui.setStatus("osa",undefined);
      ctx.ui.setWidget("osa",undefined);
    }
    start(ctx);
  });
  pi.on("session_shutdown",()=>{timer?.();store?.close();store=undefined;});
  const blockedShell=()=>worker ? {result:{output:"工单终端不执行直接脚本",exitCode:1,
    cancelled:false,truncated:false,totalLines:1,outputLines:1,totalBytes:0,outputBytes:0}} : undefined;
  pi.on("user_bash",blockedShell);
  pi.on("user_python",blockedShell);
  pi.on("tool_call",(event,ctx)=>{
    if(!worker) return;
    try {
      if(!main(ctx)||sid(ctx)!==bound) throw Error("未绑定的 Worker");
      const t=state().run("show",{id:ticket},actor(ctx));
      if(t.phase!=="working" || event.toolName!=="read" ||
        !inside(t.dir,realpathSync.native(resolve(t.dir,event.input.path))))
        throw Error("本工单当前仅允许受控只读操作");
    } catch(e) {return {block:true,reason:e.message};}
  });
  pi.on("input",(event,ctx)=>{
    if(worker && (!main(ctx)||sid(ctx)!==bound || /^\s*[!%]/.test(event.text)) && event.text!=="/quit") {
      ctx.ui.notify("Worker 未绑定或不允许直接执行命令","warning");
      return {handled:true};
    }
  });
  pi.registerCommand("osa",{
    description:"本地工单 · /osa router 启用 · /osa help",
    handler:async(args,ctx)=>{
      try {
        if(!main(ctx)) throw Error("临时助手不管理工单");
        const [op,p]=parse(args||"help");
        if(op==="help") return say(help);
        if(op==="router"&&!worker) {router=true;start(ctx);return say(help);}
        if(!router&&!worker) throw Error("先输入 /osa router");
        if(worker && (!["show","history"].includes(op)||p.id!==ticket)) throw Error("Worker 只能查看自己的工单");
        const value=state().run(op==="open"?"show":op,p,worker ? actor(ctx) : undefined);
        say(format(value));render(ctx);
      } catch(e) {ctx.ui.notify(e.message,"error");}
    },
  });
}
