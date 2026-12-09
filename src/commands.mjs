import {text} from "./common.mjs";

// Both the terminal and CLI accept the same short forms. JSON keeps multiline input intact.
export function parse(line) {
  const [op,...args]=line.trim().split(/\s+/);
  // Keep internal spacing and line breaks in the operator's words.
  const tokens=[...line.matchAll(/\S+/g)];
  const tail=n=>line.slice(tokens[n+1]?.index ?? line.length).trimEnd();
  const rest=tail(0);
  if(op==="delegate") throw Error("请用 /osa run 项目名 调研请求");
  if(rest.startsWith("{")) return [op==="new"?"create":op,JSON.parse(line.trim().slice(op.length).trim())];
  if(op==="project") return [op,{name:args[0],root:tail(1)}];
  if(op==="new") return ["create",{project:args[0],goal:tail(1)}];
  if(op==="run" && args.length>1) return ["delegate",{project:args[0],request:tail(1)}];
  if(op==="release") return [op,{id:args[0],rev:Number(args[1]),evidence:tail(2)}];
  if(op==="accept") return [op,{id:args[0],version:args[1]}];
  if(op==="approve-plan") return [op,{id:args[0],rev:Number(args[1])}];
  if(["policy.show","policy.adopt.preview"].includes(op)) return [op,args.length?{id:args[0]}:{}];
  if(op==="policy.adopt") return [op,{id:args[0],rev:Number(args[1]),expectedVersion:Number(args[2])}];
  if(op==="handoff") return [op,{id:args[0],rev:Number(args[1]),digest:args[2],reason:tail(3)}];
  if(op==="reconcile") return [op,{id:args[0],rev:Number(args[1]),action:args[2],result:args[3],evidence:tail(4)}];
  if(["prepare","handoff.preview","inspect","access.adopt"].includes(op)) return [op,{id:args[0]}];
  if(op==="attach") return ["attachment.add",{id:args[0],path:tail(1)}];
  if(op==="detach") {
    if(args.length!==2) throw Error("detach 只接受工单和附件编号");
    return ["attachment.remove",{id:args[0],attachment:args[1]}];
  }
  if(["grant","ask","feedback","propose","progress"].includes(op))
    return [op,{id:args[0],[op==="grant"?"path":"text"]:tail(1)}];
  if(["confirm","hold-confirm","resume"].includes(op) && args.length!==2)
    throw Error("此命令只接受工单号和当前编号。若要等待，请用 pause 或 hold-answer");
  if(["confirm","hold-confirm"].includes(op)) return [op,{id:args[0],question:args[1]}];
  if(["answer","hold-answer"].includes(op))
    return [op,{id:args[0],question:args[1],text:tail(2)}];
  if(op==="pause") return [op,{id:args[0],text:tail(1)}];
  if(op==="resume") return [op,{id:args[0],hold:args[1]}];
  if(op==="clue") return [op,{id:args[0],block:args[1],text:tail(2)}];
  if(["run","restrict","reopen"].includes(op)) return [op,{id:text(rest,"工单 ID")}];
  if(["show","history","transcript","stop","open"].includes(op)) return [op,{id:text(rest,"工单 ID")}];
  return [op,{}];
}

export const help=[
  "OMP Super Agent · 在普通会话输入 /osa router 启用",
  "project 项目名 绝对目录   ·   projects   ·   new 项目名 目标",
  "专用 Router：/osa run 项目名 调研请求 · 按需建单并派工",
  "list   ·   show T1   ·   open T1   ·   history T1   ·   stop T1",
  "run T1 开始或继续   ·   pause T1   ·   reopen T1   ·   feedback T1 内容",
  "grant T1 相对文件名（允许写入或覆盖）   ·   restrict T1 撤销写入",
  "ask T1 问题   ·   answer T1 Q编号 答复并继续   ·   hold-answer T1 Q编号 只记录并等待",
  "propose T1 候选   ·   confirm T1 Q编号.版本 继续   ·   hold-confirm T1 Q编号.版本 等待",
  "pause T1 等待原因   ·   resume T1 H编号 明确放行   ·   clue T1 B编号 新线索",
  "prepare T1 准备项目目录   ·   accept T1 V编号   ·   handoff.preview T1 查看接续依据",
  "handoff T1 版本 摘要 核对理由   ·   inspect T1   ·   reconcile T1 版本 动作ID done|cancel|retry|pause 依据",
  "policy.show [T1]   ·   policy.preview / policy.apply / policy.undo + JSON   ·   policy.adopt.preview T1   ·   policy.adopt T1 工单版本 策略版本",
  "transcript T1 最近对话   ·   project.settings + JSON 设置项目权限和工作约定",
  "access.adopt T1 采纳项目权限   ·   attach T1 绝对路径   ·   detach T1 附件编号",
  "approve-plan T1 工单版本   ·   listener.sources   ·   listener.events + JSON",
  "在独立终端执行 osa worker T1。命令行也支持 osa <操作> - 从 stdin 读取 JSON。",
].join("\n");
const phases={open:"待派工",working:"进行中",waiting:"等你决定",review:"待验收",paused:"已暂停",
  check:"待核对",accepted:"已验收",stopped:"已停止"};
// Acceptance is historical. A missing current delivery may also mean its evidence
// changed, so distinguish that case using unresolved feedback, never reason text.
const withdrawn=t=>t.phase==="accepted" && !t.delivery;
const outstanding=t=>(t.feedback??[]).filter(f=>!f.addressedBy);
export function phaseLabel(t) {
  if(t.hold) return (t.phase==="paused"?"":(phases[t.phase]??t.phase)+" · ")+"人工等待 "+t.hold.id;
  if(t.block) return (t.phase==="working"?"只读复评":(phases[t.phase]??t.phase))+" · 技术阻塞 "+t.block.id;
  if(withdrawn(t)) {
    const count=outstanding(t).length;
    return "历史已验收 · "+(count ? count+" 条反馈待处理" : "当前无交付，需核对");
  }
  if(t.phase==="accepted" && t.delivery?.version) return "已验收 · "+t.delivery.version;
  return phases[t.phase] ?? t.phase;
}
const priority=t=>["waiting","check","review","paused"].includes(t.phase) ? 0 : withdrawn(t) ? 1 : 2;
const ordered=rows=>[...rows].sort((a,b)=>priority(a)-priority(b));
const inline=s=>s.replace(/[\u0000-\u001f\u007f]/g," ");
function hint(t) {
  if(t.hold && !["accepted","stopped"].includes(t.phase)) {
    if(t.presence==="unknown" || t.presence==="stopping") return t.hint;
    if(t.phase==="check" || t.handoff) return "先 inspect 核对未决动作或候选，再决定放行";
    return "明确放行 /osa resume "+t.id+" "+t.hold.id+(t.question?"（仍需答复）":t.block?"（仍需核对技术阻塞）":"（继续执行）");
  }
  if(withdrawn(t)) {
    const warning=["unknown","stopping"].includes(t.presence) ? t.hint+"。 " : "";
    return warning+"查看 /osa show "+t.id+"，如需继续请在 Router 用 /osa reopen "+t.id;
  }
  if(process.env.OSA_DEMO_NAME && t.hint==="osa worker "+t.id)
    return "在新的 PowerShell 窗口运行 .\\demo\\start.ps1 worker -Run "+process.env.OSA_DEMO_NAME+" -Ticket "+t.id;
  return t.hint;
}
export function panelLines(rows) {
  const sorted=ordered(rows);
  const lines=sorted.slice(0,6).map(t=>{
    const note=t.question ? t.question.id+" "+t.question.text : t.reason || (t.delegation && t.checkpoint);
    const phase=t.delegation && t.phase==="working" && t.pending?.some(job=>job.state==="queued") ?
      (t.presence==="starting"?"启动中":"排队") : phaseLabel(t);
    return inline(t.id+" · "+phase+" / "+t.presence+" · "+t.project+" · "+t.goal.slice(0,40)+
      (note?" · "+note:"")).slice(0,140);
  });
  const hidden=sorted.slice(6).filter(t=>priority(t)<2).length;
  if(hidden) lines.push("另有 "+hidden+" 项待跟进，见 /osa list");
  return lines;
}
export function format(value) {
  if(typeof value==="string") return value;
  if(Array.isArray(value) && value.every(t=>t.presence))
    return ordered(value).map(t=>inline(t.id+"  "+phaseLabel(t)+"  "+t.project+" / "+t.presence+"  "+t.goal.slice(0,64)+"  "+hint(t))).join("\n") || "暂无记录";
  if(value?.presence) return [value.id+" · "+phaseLabel(value)+" · "+value.project+" / "+value.presence,
    value.goal,"初始范围  "+value.mandate,
    "写入范围  "+(value.access?.write==="worktree" && value.workspace?.mode==="worktree"?"本工单 worktree":
      value.writable && value.effective?.writable && value.access?.write!=="readonly"?value.files.join(", "):"只读"),
    value.access?.readRoots.length ? "额外只读目录  "+value.access.readRoots.map(root=>root.path).join(", ") : "",
    Object.keys(value.access?.commands ?? {}).length ? "可运行验证  "+Object.keys(value.access.commands).join(", ") : "",
    ...(value.attachments ?? []).map(item=>"附件  "+item.id+"  "+item.name+"  "+item.source),
    "目录  "+value.dir+(value.workspace?"":"（准备前的项目路径）"),value.guide||"",
    value.question ? value.question.id+"  "+value.question.text : "",
    "本单提问偏好（优先于项目提示）  "+(value.effective?.askGuidance || "谨慎默认，无免问例外"),
    value.hold ? "等待原因  "+value.hold.reason+" · "+value.hold.source : "",
    value.block ? "阻塞原因  "+value.block.reason+"\n解除其他等待后提供线索  /osa clue "+value.id+" "+value.block.id+" 新线索" : "",
    value.question && value.phase==="waiting" && !value.hold ?
      "仅记录并等待  /osa hold-answer "+value.id+" "+value.question.id+" 你的选择\n答复并继续  /osa answer "+value.id+" "+value.question.id+" 你的选择" : "",
    value.question?.candidate && !value.hold && value.phase==="waiting" ? "候选  "+value.question.candidate+"\n仅记录 /osa hold-confirm "+value.id+" "+value.question.id+"."+value.question.number+
      "   继续 /osa confirm "+value.id+" "+value.question.id+"."+value.question.number : "",
    value.decisions?.length ? "最近决定  "+JSON.stringify(value.decisions.at(-1)) : "",
    ...((value.clarifications??[]).map(c=>"本机澄清  "+c.note)),
    ...outstanding(value).map(f=>"待处理反馈 "+f.id+" "+f.text),
    value.checkpoint || "",value.reason || "",
    value.delivery ? "交付 "+value.delivery.version+" · "+value.delivery.digest+"\n"+value.delivery.evidence.summary : "",
    value.phase==="review" ? "核对后验收  /osa accept "+value.id+" "+value.delivery.version : "",
    value.handoff ? "接续待办 "+JSON.stringify(value.handoff) : "",
    ...value.pending.map(j=>j.state+" "+j.action+" "+JSON.stringify(j.detail)),
    "会话  "+(value.session?.id || "未绑定")+(value.session && !value.historyFilePresent ? " · 未找到已保存历史" : ""),
    "工单记录版本  "+value.rev,hint(value)].filter(Boolean).join("\n");
  return JSON.stringify(value,null,2);
}
