import { spawn } from "node:child_process";
import { isAbsolute,resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { requireThat as must } from "./common.mjs";

const helper=fileURLToPath(new URL("../bin/osa-notice.ps1",import.meta.url));
const phases={
  review:"交付待验收",
  accepted:"已有结果",
  waiting:"等你答复",
  paused:"工单已暂停",
  check:"工单需要核对",
};
const pathIsAbsolute=path=>typeof path==="string" && isAbsolute(path) && !/[\u0000-\u001f]/.test(path);

function desktop(action,{id,entry,home,title,body,executable=process.execPath}) {
  must(process.platform==="win32","此入口需要 Windows 桌面");
  must(typeof id==="string" && /^T[1-9]\d*$/.test(id),"无效工单号");
  must(pathIsAbsolute(entry) && pathIsAbsolute(home) && pathIsAbsolute(executable),"入口和状态目录必须是绝对路径");
  const omp=process.env.OSA_OMP_CLI ? resolvePath(process.env.OSA_OMP_CLI) : undefined;
  must(!omp || pathIsAbsolute(omp),"无效的 OSA_OMP_CLI 路径");
  const payload={action,id,entry,home,title,body,omp,executable};
  const encoded=Buffer.from(JSON.stringify(payload),"utf8").toString("base64");
  return new Promise((resolve,reject)=>{
    const child=spawn("pwsh.exe",["-NoLogo","-NoProfile","-NonInteractive","-STA","-File",helper],{
      detached:true,windowsHide:true,stdio:["ignore","pipe","pipe"],
      env:{...process.env,OSA_DESKTOP_PAYLOAD:encoded},
    });
    let stdout="",stderr="",ready=false;
    function fail(message) {
      clearTimeout(deadline);
      reject(Error("Windows 桌面入口失败 · "+message));
    }
    const deadline=setTimeout(()=>{
      child.kill();
      fail("等待桌面响应超时");
    },8000);
    child.on("error",error=>fail(error.message));
    child.stdout.setEncoding("utf8").on("data",chunk=>{
      stdout=(stdout+chunk).slice(-500);
      if(ready || !stdout.split(/\r?\n/).includes("OSA_DESKTOP_READY")) return;
      ready=true;
      clearTimeout(deadline);
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      resolve();
    });
    child.stderr.setEncoding("utf8").on("data",chunk=>{stderr=(stderr+chunk).slice(-500);});
    child.once("close",code=>{
      if(!ready) fail(stderr.trim() || "桌面进程退出 "+code);
    });
  });
}

export function openWorkerTerminal({id,entry,home,executable}) {
  return desktop("open",{id,entry,home,executable});
}

export function notifyDesktop({ticket,entry,home}) {
  const version=ticket.delivery?.version;
  const question=ticket.question?.id;
  const label=typeof version==="string" && /^V[1-9]\d*$/.test(version) ? version
    : typeof question==="string" && /^Q[1-9]\d*$/.test(question) ? question : "";
  return desktop("notify",{
    id:ticket.id,entry,home,
    title:"OMP Super Agent · "+ticket.id,
    body:[phases[ticket.phase] || "需要查看",label,"点击打开工单"].filter(Boolean).join(" · "),
  });
}
