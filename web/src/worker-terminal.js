// Online attachment depends on the live host. Only offline resume needs a file.
export function workerTerminal({presence,phase,mode,hosted,background,hasSession}) {
  if(presence==="unknown") return {hint:"会话占用待核对。请先在 Worker 页面核实原进程和写入结果。"};
  if(presence==="starting") return {hint:"Worker 正在启动，会话就绪后可接入。"};
  if(presence==="stopping") return {hint:"Worker 正在退出，请等待占用释放。"};
  if(presence==="online") {
    if(hosted ?? (mode==="pty")) return {canOpen:true,hint:background
      ? "可随时接入当前 Worker。断开后任务继续，任务结束且无人连接时终端会自动退出。"
      : "可接入当前 Worker，网页和本机共用一个终端。"};
    if(mode==="rpc") return {hint:"此 Worker 使用旧版后台 RPC，运行中没有可接入的终端。请等待本轮结束，再打开原会话。"};
    if(mode==="native") return {hint:"此会话正在独立的本机终端运行。请回到原窗口，退出后可从网页恢复。"};
    return {hint:"正在核对终端类型，请稍后再试。"};
  }
  if(phase==="stopped") return {hint:"工单已停止，重开后才能继续会话。"};
  if(presence==="offline" && hasSession) return {canOpen:true,hint:"打开终端将恢复原会话。"};
  return {hint:"等待 Worker 建立会话，也可在 Worker 页面手动启动。"};
}
