// Windows release verification. Each driver uses isolated state and local fixtures.
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from "node:fs";
import {tmpdir,release} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {stripVTControlCharacters} from "node:util";

const repo=resolve(import.meta.dirname,"..");
const bun=join(repo,".runtime/node_modules/bun/bin/bun.exe");
const pwsh=process.argv[2]||"pwsh";
const parent=resolve(tmpdir()),scratch=mkdtempSync(join(parent,"osa-final-"));
const report=join(repo,".runtime/verification.md");
const env={...process.env,OSA_TEST_LINKS:"1",OSA_DEMO_ROOT:scratch,OSA_REVIEW_ROOT:scratch,NO_COLOR:"1"};
for(const k of ["OSA_USER","OSA_HOME","OSA_ROLE","OSA_TOKEN","OSA_OMP_CLI","OSA_TICKET","OSA_LAUNCHER"]) delete env[k];
const hash=createHash("sha256");
for(const path of ["index.ts","package.json","bin","src","skills","rules","agents","examples","demo","test","scripts","experiments/acceptance-040/journey.mjs","experiments/terminal/fixture.mjs"]) add(path);
function add(path) {
  if(statSync(join(repo,path)).isDirectory()) {
    for(const name of readdirSync(join(repo,path)).sort()) add(path+"/"+name);
  } else if(!path.endsWith(".md") || path.startsWith("skills/") || path.startsWith("rules/") || path.startsWith("agents/")) {
    hash.update(path+"\0").update(readFileSync(join(repo,path),"utf8").replaceAll("\r\n","\n")).update("\0");
  }
}
const fingerprint=hash.digest("hex");
const meta=cmd=>spawnSync(cmd[0],cmd.slice(1),{cwd:repo,encoding:"utf8",windowsHide:true}).stdout.trim();
const lines=["# 本地 MVP 统一回归记录","",
  "运行时间 "+new Date().toLocaleString("zh-CN",{timeZone:"Asia/Hong_Kong"})+"（香港）",
  "", "Windows "+release()+" · Node "+process.version+" · Bun "+meta([bun,"--version"])+" · "+meta(["git","--version"]),
  "", "产品、演示和检查脚本的 SHA-256 为 `"+fingerprint+"`。计算范围见[运行器](../../../scripts/verify.mjs)。",
  "", "测试使用合成数据、临时项目和本地脚本模型。LIMIT、SKIP 或命令失败均不算完整通过。"];
let failures=0;
function run(title,exe,args) {
  console.log("Running",title);
  const r=spawnSync(exe,args,{cwd:repo,env,encoding:"utf8",windowsHide:true,timeout:360000,maxBuffer:8*1024*1024});
  let output=stripVTControlCharacters([r.stdout,r.stderr,r.error?.message].filter(Boolean).join("\n")).trim();
  for(const [path,label] of [[scratch,"<demo>"],[repo,"<repo>"],[parent,"<temp>"],[process.env.USERPROFILE,"<user>"]])
    if(path) output=output.replaceAll(path,label).replaceAll(path.replaceAll("\\","/"),label);
  const pass=r.status===0 && !/\b(LIMIT|SKIP)\b|\(skip\)|\d+ tests? skipped/i.test(output) && !output.includes("\uFFFD");
  if(!pass) failures++;
  lines.push("","## "+title+" · "+(pass?"通过":"需核对"),"","退出码 "+r.status,"","```text",output,"```");
  writeFileSync(report,lines.join("\n")+"\n");
  console.log(pass?"PASS":"CHECK",title,pass?"":output.slice(-1200));
  return r.status===0;
}
try {
  run("存储、工作区、策略和消息",bun,["test","--timeout","60000","./test"]);
  run("PowerShell 中文输入与人工报告",pwsh,["-NoProfile","-File","test/operator.ps1"]);
  for(const [name,title] of [["terminal-m1","M1 独立终端"],["terminal-m2","M2 决策与文件授权"],
    ["terminal-m3","M3 损坏接续"],["helper","临时助手隔离与重派"],["interruption","中断后人工核对"],
    ["upgrade","M1 数据升级"]]) run(title,bun,["test/"+name+".mjs"]);
  run("单任务助手隔离",bun,["test/helper.mjs","--single"]);
  run("谨慎提示、人工放行与技术复评",bun,["test/intervention.mjs"]);
  run("升级时保留旧人工暂停",bun,["test/hold-upgrade.mjs"]);
  run("验收后反馈提醒",bun,["test/alert-terminal.mjs",join(repo,".runtime/node_modules")]);
  run("双工单人工旅程的自动复跑",bun,["demo/check.mjs",pwsh]);
  run("验收后反馈与九单总览",bun,["experiments/acceptance-040/journey.mjs",pwsh]);
  const ps=(title,file,...args)=>run(title,pwsh,["-NoProfile","-File","demo/"+file+".ps1",...args,"-Run","verify"]);
  const created=ps("准备独立渠道演示","start","new","-NoWindow");
  const stopped=ps("停止模型并保留状态","start","stop");
  if(created && stopped) {
    ps("离线渠道收发和回执核对","channels","all");
    ps("重放渠道旅程","channels","all");
  }
  lines.push("",failures?"有 "+failures+" 项需核对。":"全部命令通过，没有跳过上述检查。","");
  writeFileSync(report,lines.join("\n"));
  if(failures) process.exitCode=1;
  else if(dirname(scratch)===parent && basename(scratch).startsWith("osa-final-"))
    rmSync(scratch,{recursive:true,force:true,maxRetries:10,retryDelay:200});
} finally {
  console.log("Report:",report);
  if(failures) console.log("Retained test directory:",scratch);
}
