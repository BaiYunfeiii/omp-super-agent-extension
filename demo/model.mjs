// Deterministic local OpenAI-compatible fixture. Never contact a model provider.
import {randomUUID} from "node:crypto";
import {existsSync,writeFileSync} from "node:fs";
import {join} from "node:path";

function work(content) {
  const parts = typeof content === "string" ? [content] : (content ?? []).map(p=>p.text ?? "");
  for (const part of parts) {
    const match = /OSA_WORK\s+(\{[^\n]*\})/.exec(part);
    if (!match) continue;
    try { return JSON.parse(match[1]); } catch { /* malformed fixture input stays chat */ }
  }
}

const tool = (action,text) => ({tool_calls:[{index:0,id:"call_"+randomUUID().replaceAll("-",""),
  type:"function",function:{name:"osa_work",arguments:JSON.stringify({action,text})}}]});
const report = (summary,checks,files,t) => tool("report",JSON.stringify({summary,checks,files,
  addressed:(t?.feedback??[]).filter(f=>!f.addressedBy).map(f=>f.id)}));
const help = {content:"这是本地脚本模型，只演示固定流程。Router 可用 /osa list，Worker 可用 /osa show T1 查看自己的工单。普通聊天不会代替明确答复。"};

function respond({messages=[],tools=[]}) {
  const last = messages.at(-1);
  if(last?.role==="tool") {
    const call=messages.findLast(m=>m.role==="assistant")?.tool_calls?.at(-1);
    if(call?.function?.name!=="osa_work") return help;
    const action=JSON.parse(call.function.arguments).action;
    const result=JSON.stringify(last.content);
    if(action==="write" && result.includes("layout.txt") && result.includes("digest"))
      return report("布局演示稿已写入 layout.txt，请核对方案。","受控写入返回文件摘要。请在验收时打开文件核对，未运行界面或音频测试。",["layout.txt"],
        work(messages.findLast(m=>m.role==="user")?.content));
    return {content:"模拟回合结束。请用 /osa show 加工单号查看结果，以实际状态和工具回执为准。"};
  }
  if(last?.role!=="user" || !tools.some(t=>t.function?.name==="osa_work")) return help;
  const t=work(last.content);
  if(!t?.id || !t.goal) return help;
  if(!/布局|页面|layout|全屏|侧栏/i.test(t.goal) && !t.files?.includes("layout.txt"))
    return report("只读调查示例：建议先对比安静与噪声环境下的音高曲线，记录抖动和采样间隔。",
      "仅演示报告流转，未采集音频、修改文件或执行算法测试。",[],t);
  const answer=t.decisions?.at(-1)?.text;
  if(!answer) return tool("ask","练习页要突出练习内容，我建议 A 全屏，代价是切换页面时要先退出。B 保留侧栏，切换方便但占用空间。你倾向哪种？样稿尚未写入，正在等你决定。");
  if(!t.files?.includes("layout.txt"))
    return tool("ask","已记录方案。请先在 Router 授权本工单写入 layout.txt，再明确答复布局选择。");
  const feedback=(t.feedback??[]).map(f=>"反馈："+f.text);
  const sketch=/侧栏|sidebar|^b\b/i.test(answer)
    ? "左侧保留练习目录，右侧显示当前音高、目标音高和暂停按钮。"
    : /全屏|full\s*screen|^a\b/i.test(answer)
      ? "隐藏目录，音高曲线铺满练习区域，底部保留暂停和退出。"
      : "请按上方选择核对具体布局。";
  return tool("write",JSON.stringify({path:"layout.txt",content:[
    "练习页 · 布局验收样稿", "", "工单 "+t.id, "目标："+t.goal, "最近决定："+answer,
    "",sketch,...feedback,"", "本文件由本地脚本模型生成，仅验证工单、授权和交付流程。","",
  ].join("\n")}));
}

export function startModel({port=0,instance=randomUUID()}={}) {
  return Bun.serve({hostname:"127.0.0.1",port,async fetch(req) {
    const path=new URL(req.url).pathname;
    if(path==="/health") return Response.json({instance,pid:process.pid});
    if(path!=="/v1/chat/completions" || req.method!=="POST") return new Response(null,{status:404});
    try {
      const body=await req.json(), delta=respond(body);
      const id="demo-"+randomUUID(), created=Math.floor(Date.now()/1000);
      const chunk=(delta,finish_reason=null)=>"data: "+JSON.stringify({id,created,model:body.model,
        object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}]})+"\n\n";
      return new Response(chunk({role:"assistant"})+chunk(delta,delta.tool_calls?"tool_calls":"stop")+"data: [DONE]\n\n",
        {headers:{"Content-Type":"text/event-stream"}});
    } catch { return new Response("Invalid demo request",{status:400}); }
  }});
}

if(import.meta.main) {
  const managed=process.argv[2]==="--managed";
  const instance=randomUUID(), server=startModel({port:Number(process.argv[managed?3:2]??0),instance});
  if(managed) {
    writeFileSync("model.json",JSON.stringify({port:server.port,instance,pid:process.pid}));
    const timer=setInterval(()=>{
      if(existsSync(join(process.cwd(),"stop-"+instance))) {
        clearInterval(timer); server.stop(true);
      }
    },250);
  }
  console.log(server.url.origin+"/v1");
}
