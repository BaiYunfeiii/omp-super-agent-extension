import {spawn} from "node:child_process";
import {randomUUID} from "node:crypto";
import {existsSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";

const [action,runArg,ticketArg,noWindow,...args]=process.argv.slice(2);
const here=import.meta.dirname, repo=resolve(here,"..");
const base=resolve(process.env.OSA_DEMO_ROOT||join(process.env.LOCALAPPDATA,"OMP-Super-Agent-Demo"));
const latest=join(base,"latest");
const bun=join(repo,".runtime/node_modules/bun/bin/bun.exe");
const read=p=>readFileSync(p,"utf8").trim();
const save=(p,data)=>writeFileSync(p,JSON.stringify(data,null,2)+"\n");
const json=p=>existsSync(p)?JSON.parse(read(p)):null;
const fail=message=>{throw Error(message);};
const quiet=noWindow==="quiet=True";
const name=runArg.slice(4)||(action==="new"?"run-"+randomUUID().slice(0,8):existsSync(latest)?read(latest):"");
if(!/^[a-zA-Z0-9_-]{1,48}$/.test(name)) fail("请先运行 -Action new，或用 -Run 指定已有演示。");
mkdirSync(base,{recursive:true});
const home=join(base,name), profile=join(home,"profile"), state=join(home,"state");
const info=join(home,"model.json"), marker=join(home,"run.json");
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
  /^(path|pathext|systemroot|systemdrive|windir|comspec|term|lang|wt_session)$/i.test(k)));
Object.assign(env,{
  OSA_DEMO_NAME:name,
  HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,TEMP:home,TMP:home,
  XDG_CONFIG_HOME:home,XDG_DATA_HOME:home,XDG_CACHE_HOME:home,
  PI_CODING_AGENT_DIR:profile,OMP_DAEMON_DIR:join(home,"daemon"),OMP_DAEMON_IDLE_EXIT_GRACE_MS:"250",
  OSA_HOME:state,OSA_OMP_CLI:join(here,"omp.mjs"),
  HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1",
  GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:join(home,"empty"),GIT_CEILING_DIRECTORIES:base,
  PI_NOTIFICATIONS:"off",PI_NO_TITLE:"1",
});
const origin=meta=>"http://127.0.0.1:"+meta.port;
async function online(meta) {
  if(!Number.isInteger(meta?.port)) return false;
  try {
    const r=await fetch(origin(meta)+"/health",{signal:AbortSignal.timeout(800),redirect:"error"});
    return (await r.json()).instance===meta.instance;
  } catch {return false;}
}
async function waitFor(check) {
  for(let i=0;i<80;i++) {if(await check()) return;await new Promise(done=>setTimeout(done,125));}
  fail("本轮模拟模型未能完成操作。请检查端口占用并运行 status。");
}
async function model() {
  const old=json(info);
  if(await online(old)) return old;
  const child=spawn(bun,[join(here,"model.mjs"),"--managed",String(old?.port??0)],
    {cwd:home,env,detached:true,windowsHide:true,stdio:"ignore"});
  child.unref();
  await waitFor(async()=>{
    let meta;
    try {meta=json(info);} catch {return false;}
    return meta?.pid===child.pid && await online(meta);
  });
  return json(info);
}
async function osa(argv,silent=false) {
  const proc=spawn(bun,[join(repo,"bin/osa.mjs"),...argv],{
    cwd:home,env,stdio:["inherit",silent?"ignore":"inherit","inherit"],
  });
  const code=await new Promise((ok,reject)=>{proc.once("error",reject);proc.once("close",ok);});
  if(code!==0) fail("OSA 退出 "+code);
}

if(action==="new") {
  if(existsSync(home)) fail("名称已存在。用 resume 找回，或换一个 -Run。");
  mkdirSync(home);
  mkdirSync(profile);
  save(marker,{name});
  for(const project of ["layout","research"]) {
    const path=join(home,project);
    mkdirSync(path);
    writeFileSync(join(path,"README.md"),project==="layout"?"# 练习页布局演示\n":"# 音高研究演示\n");
    await osa(["project",project,path],true);
  }
  process.stdout.write("已登记 layout 和 research 两个演示项目。\n");
}
if(!existsSync(home) || realpathSync.native(home)!==join(realpathSync.native(base),name) || json(marker)?.name!==name)
  fail("未找到匹配的演示目录。");
if(action==="stop") {
  const meta=json(info);
  if(await online(meta)) {
    if(!/^[a-f0-9-]{36}$/.test(meta.instance)) fail("模拟实例标识异常。");
    writeFileSync(join(home,"stop-"+meta.instance),"stop");
    await waitFor(async()=>!await online(meta));
  }
  console.log("已停止本轮模拟模型，工单和会话已保留。");
} else if(action==="status") {
  const meta=json(info);
  console.log(JSON.stringify({name,home,state,profile,online:await online(meta),port:meta?.port},null,2));
} else if(action==="cli") {
  env.OSA_DEMO_ORIGIN=origin(json(info)??{port:1});
  await osa(args);
} else {
  const ticket=ticketArg.slice(7);
  if(action==="worker" && !/^T\d+$/.test(ticket)) fail("请用 -Ticket T1 指定工单。");
  const meta=await model();
  env.OSA_DEMO_ORIGIN=origin(meta);
  save(join(profile,"config.yml"),{
    startup:{setupWizard:false,checkUpdate:false},update:{auto:false},composer:{predictions:false},
    spelling:{autocomplete:"off"},mcp:{shared:false,enableProjectConfig:false},
    modelRoles:{default:"fixture/local"},task:{crossInstance:false},retry:{enabled:false},
  });
  save(join(profile,"models.yml"),{providers:{fixture:{
    api:"openai-completions",baseUrl:origin(meta)+"/v1",apiKey:"local-fixture",
    models:[{id:"local",name:"OSA 本机演示",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
  }}});
  if(["new","resume"].includes(action) && !process.env.OSA_DEMO_NO_LATEST) writeFileSync(latest,name+"\n");
  console.log("演示 "+name+" · "+home+"\n使用本地脚本模型。结束后运行 .\\demo\\start.ps1 -Action stop -Run "+name);
  if(!quiet) await osa(action==="worker"?["worker",ticket]:["router","--standalone"]);
}
