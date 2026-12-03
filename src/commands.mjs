import {text} from "./common.mjs";

// Both the terminal and CLI accept the same short forms. JSON keeps multiline input intact.
export function parse(line) {
  const [op,...args]=line.trim().split(/\s+/);
  const rest=args.join(" ");
  if(rest.startsWith("{")) return [op,JSON.parse(line.trim().slice(op.length).trim())];
  if(op==="project") return [op,{name:args[0],root:args.slice(1).join(" ")}];
  if(op==="new") return ["create",{project:args[0],goal:args.slice(1).join(" ")}];
  if(op==="release") return [op,{id:args[0],rev:Number(args[1]),evidence:args.slice(2).join(" ")}];
  if(op==="accept") return [op,{id:args[0],version:args[1]}];
  if(op==="handoff") return [op,{id:args[0],rev:Number(args[1]),digest:args[2],reason:args.slice(3).join(" ")}];
  if(op==="reconcile") return [op,{id:args[0],rev:Number(args[1]),action:args[2],result:args[3],evidence:args.slice(4).join(" ")}];
  if(["prepare","handoff.preview","inspect"].includes(op)) return [op,{id:args[0]}];
  if(["grant","ask","feedback","propose","progress"].includes(op))
    return [op,{id:args[0],[op==="grant"?"path":"text"]:args.slice(1).join(" ")}];
  if(["answer","confirm"].includes(op)) return [op,{id:args[0],question:args[1],text:args.slice(2).join(" ")}];
  if(["run","pause","restrict","reopen"].includes(op)) return [op,{id:text(rest,"工单 ID")}];
  if(["show","history","stop","open"].includes(op)) return [op,{id:text(rest,"工单 ID")}];
  return [op,{}];
}

export const help=[
  "OMP Super Agent · 在普通会话输入 /osa router 启用",
  "project 项目名 绝对目录   ·   projects   ·   new 项目名 目标",
  "list   ·   show T1   ·   open T1   ·   history T1   ·   stop T1",
  "run T1 开始或继续   ·   pause T1   ·   reopen T1   ·   feedback T1 内容",
  "grant T1 相对文件名（允许写入或覆盖）   ·   restrict T1 撤销写入",
  "ask T1 问题   ·   answer T1 Q编号 明确答复   ·   propose T1 候选   ·   confirm T1 Q编号.版本",
  "prepare T1 准备项目目录   ·   accept T1 V编号   ·   handoff.preview T1 查看接续依据",
  "handoff T1 版本 摘要 核对理由   ·   inspect T1   ·   reconcile T1 版本 动作ID done|cancel|retry|pause 依据",
  "在独立终端执行 osa worker T1。命令行也支持 osa <操作> - 从 stdin 读取 JSON。",
].join("\n");
export function format(value) {
  if(typeof value==="string") return value;
  if(Array.isArray(value) && value.every(t=>t.presence))
    return value.map(t=>t.id+"  "+t.project+"  "+t.phase+" / "+t.presence+"  "+t.goal.slice(0,64)+"  "+t.hint).join("\n") || "暂无记录";
  if(value?.presence) return [value.id+" · "+value.project+" · "+value.phase+" / "+value.presence,
    value.goal,"初始范围  "+value.mandate,"写入清单  "+(value.writable?value.files.join(", "):"只读"),"目录  "+value.dir,
    value.question ? value.question.id+"  "+value.question.text : "",
    value.question?.candidate ? "候选  "+value.question.candidate+"  /osa confirm "+value.id+" "+value.question.id+"."+value.question.number : "",
    value.decisions?.length ? "最近决定  "+JSON.stringify(value.decisions.at(-1)) : "",
    value.checkpoint || "",value.reason || "",
    value.delivery ? "交付 "+value.delivery.version+" · "+value.delivery.digest+"\n"+value.delivery.evidence.summary : "",
    value.handoff ? "接续待办 "+JSON.stringify(value.handoff) : "",
    ...value.pending.map(j=>j.state+" "+j.action+" "+JSON.stringify(j.detail)),
    "会话  "+(value.session?.id || "未绑定")+(value.session && !value.historyFilePresent ? " · 未找到已保存历史" : ""),
    "版本  "+value.rev,value.hint].filter(Boolean).join("\n");
  return JSON.stringify(value,null,2);
}
