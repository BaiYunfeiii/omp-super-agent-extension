import {text} from "./common.mjs";

// Both the terminal and CLI accept the same short forms. JSON keeps multiline input intact.
export function parse(line) {
  const [op,...args]=line.trim().split(/\s+/);
  // Keep internal spacing and line breaks in the operator's words.
  const tokens=[...line.matchAll(/\S+/g)];
  const tail=n=>line.slice(tokens[n+1]?.index ?? line.length).trimEnd();
  const rest=tail(0);
  if(rest.startsWith("{")) return [op==="new"?"create":op,JSON.parse(line.trim().slice(op.length).trim())];
  if(op==="project") return [op,{name:args[0],root:tail(1)}];
  if(op==="new") return ["create",{project:args[0],goal:tail(1)}];
  if(op==="release") return [op,{id:args[0],rev:Number(args[1]),evidence:tail(2)}];
  if(op==="accept") return [op,{id:args[0],version:args[1]}];
  if(op==="approve-plan") return [op,{id:args[0],rev:Number(args[1])}];
  if(["policy.show","policy.adopt.preview"].includes(op)) return [op,args.length?{id:args[0]}:{}];
  if(op==="policy.adopt") return [op,{id:args[0],rev:Number(args[1]),expectedVersion:Number(args[2])}];
  if(op==="handoff") return [op,{id:args[0],rev:Number(args[1]),digest:args[2],reason:tail(3)}];
  if(op==="reconcile") return [op,{id:args[0],rev:Number(args[1]),action:args[2],result:args[3],evidence:tail(4)}];
  if(["prepare","handoff.preview","inspect"].includes(op)) return [op,{id:args[0]}];
  if(["grant","ask","feedback","propose","progress"].includes(op))
    return [op,{id:args[0],[op==="grant"?"path":"text"]:tail(1)}];
  if(["answer","confirm"].includes(op)) return [op,{id:args[0],question:args[1],text:tail(2)}];
  if(["run","pause","restrict","reopen"].includes(op)) return [op,{id:text(rest,"工单 ID")}];
  if(["show","history","transcript","stop","open"].includes(op)) return [op,{id:text(rest,"工单 ID")}];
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
  "policy.show [T1]   ·   policy.preview / policy.apply / policy.undo + JSON   ·   policy.adopt.preview T1   ·   policy.adopt T1 工单版本 策略版本",
  "transcript T1 最近对话   ·   project.settings + JSON 设置后续工单的 Git 基线、分支前缀及交付说明",
  "approve-plan T1 工单版本   ·   listener.sources   ·   listener.events + JSON",
  "在独立终端执行 osa worker T1。命令行也支持 osa <操作> - 从 stdin 读取 JSON。",
].join("\n");
const phases={open:"待派工",working:"进行中",waiting:"等你决定",review:"待验收",paused:"已暂停",
  check:"待核对",accepted:"已验收",stopped:"已停止"};
export const phaseLabel=t=>phases[t.phase] ?? t.phase;
function hint(t) {
  if(process.env.OSA_DEMO_NAME && t.hint==="osa worker "+t.id)
    return "在新的 PowerShell 窗口运行 .\\demo\\start.ps1 worker -Run "+process.env.OSA_DEMO_NAME+" -Ticket "+t.id;
  return t.hint;
}
export function format(value) {
  if(typeof value==="string") return value;
  if(Array.isArray(value) && value.every(t=>t.presence))
    return value.map(t=>t.id+"  "+t.project+"  "+phaseLabel(t)+" / "+t.presence+"  "+t.goal.slice(0,64)+"  "+hint(t)).join("\n") || "暂无记录";
  if(value?.presence) return [value.id+" · "+value.project+" · "+phaseLabel(value)+" / "+value.presence,
    value.goal,"初始范围  "+value.mandate,"写入清单  "+(value.writable && value.effective?.writable?value.files.join(", "):"只读"),
    "目录  "+value.dir+(value.workspace?"":"（准备前的项目路径）"),value.guide||"",
    value.question ? value.question.id+"  "+value.question.text : "",
    value.question && value.phase==="waiting" ? "明确答复  /osa answer "+value.id+" "+value.question.id+" 你的选择" : "",
    value.question?.candidate ? "候选  "+value.question.candidate+"  /osa confirm "+value.id+" "+value.question.id+"."+value.question.number : "",
    value.decisions?.length ? "最近决定  "+JSON.stringify(value.decisions.at(-1)) : "",
    ...value.feedback.filter(f=>!f.addressedBy).map(f=>"待处理反馈 "+f.id+" "+f.text),
    value.checkpoint || "",value.reason || "",
    value.delivery ? "交付 "+value.delivery.version+" · "+value.delivery.digest+"\n"+value.delivery.evidence.summary : "",
    value.phase==="review" ? "核对后验收  /osa accept "+value.id+" "+value.delivery.version : "",
    value.handoff ? "接续待办 "+JSON.stringify(value.handoff) : "",
    ...value.pending.map(j=>j.state+" "+j.action+" "+JSON.stringify(j.detail)),
    "会话  "+(value.session?.id || "未绑定")+(value.session && !value.historyFilePresent ? " · 未找到已保存历史" : ""),
    "工单记录版本  "+value.rev,hint(value)].filter(Boolean).join("\n");
  return JSON.stringify(value,null,2);
}
