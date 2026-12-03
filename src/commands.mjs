import {text} from "./common.mjs";

// Both the terminal and CLI accept the same short forms. JSON keeps multiline input intact.
export function parse(line) {
  const [op,...args]=line.trim().split(/\s+/);
  const rest=args.join(" ");
  if(rest.startsWith("{")) return [op,JSON.parse(line.trim().slice(op.length).trim())];
  if(op==="project") return [op,{name:args[0],root:args.slice(1).join(" ")}];
  if(op==="new") return ["create",{project:args[0],goal:args.slice(1).join(" ")}];
  if(op==="release") return [op,{id:args[0],rev:Number(args[1]),evidence:args.slice(2).join(" ")}];
  if(["show","history","stop","open"].includes(op)) return [op,{id:text(rest,"工单 ID")}];
  return [op,{}];
}

export const help=[
  "OMP Super Agent · 在普通会话输入 /osa router 启用",
  "project 项目名 绝对目录   ·   projects   ·   new 项目名 目标",
  "list   ·   show T1   ·   open T1   ·   history T1   ·   stop T1",
  "在独立终端执行 osa worker T1。命令行也支持 osa <操作> - 从 stdin 读取 JSON。",
].join("\n");
export function format(value) {
  if(typeof value==="string") return value;
  if(Array.isArray(value) && value.every(t=>t.presence))
    return value.map(t=>t.id+"  "+t.project+"  "+t.phase+" / "+t.presence+"  "+t.goal.slice(0,64)+"  "+t.hint).join("\n") || "暂无记录";
  if(value?.presence) return [value.id+" · "+value.project+" · "+value.phase+" / "+value.presence,
    value.goal,"范围  "+value.mandate,"目录  "+value.dir,
    "会话  "+(value.session?.id || "未绑定")+(value.session && !value.historyFilePresent ? " · 未找到已保存历史" : ""),
    "版本  "+value.rev,value.hint].join("\n");
  return JSON.stringify(value,null,2);
}
