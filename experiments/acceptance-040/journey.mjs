// Run with the repository's Bun and pass an absolute pwsh 7 path.
// Only public commands, terminal output, and demo artifacts are used as evidence.
import assert from "node:assert/strict";
import {existsSync,mkdtempSync,readFileSync,readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {stripVTControlCharacters as plain} from "node:util";
import {PtySession} from "../../.runtime/node_modules/@oh-my-pi/pi-natives/native/index.js";

const repo=resolve(import.meta.dir,"../.."), shell=process.argv[2], run="independent";
if(process.argv[3]!=="isolated"){
  const base=mkdtempSync(join(resolve(process.env.OSA_REVIEW_ROOT || tmpdir()),"osa-review-"));
  console.error("Local evidence directory (retained):",base);
  process.exit(await Bun.spawn([process.execPath,import.meta.path,shell,"isolated"],{
    cwd:repo,stdout:"inherit",stderr:"inherit",
    env:{...process.env,OSA_DEMO_ROOT:base,OSA_DEMO_NO_LATEST:"1"}
  }).exited);
}
const home=join(process.env.OSA_DEMO_ROOT,run), file=join(home,"layout","layout.txt");
const read=p=>readFileSync(p,"utf8");
const ps=(name,...args)=>["-NoProfile","-File",join(repo,"demo",name+".ps1"),...args,"-Run",run];
function invoke(cmd){
  const r=Bun.spawnSync(cmd,{cwd:repo,stdin:"ignore",timeout:120000});
  assert.equal(r.exitCode,0,String(r.stderr));
  return String(r.stdout);
}
const call=(name,...args)=>invoke([shell,...ps(name,...args)]);
const cli=(...args)=>JSON.parse(invoke(["node",join(repo,"demo/control.mjs"),"cli","run="+run,"ticket=","quiet=True",...args]));
const a=()=>cli("show","T1"), b=()=>cli("show","T2");
const terms=[];
// A widget or notification may mention feedback even when the list omits it.
// Match the list's project / presence columns and the action on the same T1 row.
function assertFollowUp(screen,count){
  const row=screen.match(/T1[ \t]+[^\r\n]{0,70}?layout[ \t]*\/[ \t]*offline[ \t]+练习页面布局[^\r\n]{0,90}/u)?.[0];
  assert.ok(row,count+" tickets: missing T1 list row");
  assert.match(row,/^T1[ \t]+历史已验收[ \t]*·[ \t]*1[ \t]*条反馈待处理/u);
  assert.match(row,/\/osa reopen T1(?!\d)/u);
  console.log("PASS "+count+" tickets: "+row.slice(0,row.indexOf("/osa reopen T1")+"/osa reopen T1".length));
}
async function open(role,id){
  const tty=new PtySession();
  let out="",ended=false;
  const done=tty.startArgv({application:shell,cwd:repo,cols:150,rows:44,timeoutMs:300000,
    args:ps("start",role,...(id?["-Ticket",id]:[]))},(e,s)=>{out+=e||s;})
    .finally(()=>{ended=true;});
  terms.push({tty,done});
  async function wait(test){
    const until=Date.now()+45000;
    while(!test(plain(out))){
      if(ended || Date.now()>until) throw Error(String(test)+"\n"+plain(out).slice(-1600));
      await Bun.sleep(180);
    }
  }
  await wait(s=>s.includes(id?"Worker":"Router"));
  await Bun.sleep(450);
  return {
    async send(cmd,test){
      console.log(id||"R",cmd);
      out="";
      tty.write(cmd+"\r");
      await wait(typeof test==="string"?s=>s.includes(test):test);
      await Bun.sleep(220);
      return plain(out);
    },
    async close(){tty.write("/quit\r");assert.equal((await done).exitCode,0);}
  };
}
try{
  console.log(new Date().toISOString());
  let r=await open("new");
  await r.send("/osa new layout 练习页面布局",()=>cli("list").length===1);
  await r.send("/osa new research 调查音高抖动",()=>cli("list").length===2);
  await r.send("/osa grant T1 layout.txt",()=>a().files.includes("layout.txt"));
  await r.send("/osa list","待派工");
  let x=await open("worker","T1");
  const y=await open("worker","T2");
  await r.send("/osa run T1",()=>a().phase==="waiting");
  await r.send("/osa run T2",()=>b().phase==="review");
  await r.send("/osa list",s=>s.includes("等你决定")&&s.includes("待验收"));
  assert(!existsSync(file));
  const q=a().question.id;
  assert.notEqual(a().session.id,b().session.id);
  await r.close();
  await x.send("/osa show T1","/osa answer T1 "+q);
  await x.send("我想选侧栏，可以吗？","普通聊天不会代替明确答复");
  await x.send("/osa answer T1 Q9999 侧栏","请核对最新问题和候选版本");
  assert.equal(a().question.id,q);
  assert.equal(a().decisions.length,0);
  assert(!existsSync(file));
  console.log("PASS waiting + review, no draft, chat and mistyped answer leave question open");
  await x.send("/osa answer T1 "+q+" 全屏",()=>a().phase==="review");
  const original=a().session.id;
  assert.equal(a().decisions.length,1);
  assert.equal(a().decisions[0].source,"worker-terminal");
  assert.match(read(file),/最近决定：全屏/);
  r=await open("router");
  await r.send("/osa show T1",s=>s.includes("worker-terminal")&&s.includes(original)&&s.includes("accept T1 V1"));
  await r.send("/osa show T2",s=>s.includes("只读调查示例")&&s.includes("accept T2 V1"));
  console.log("PASS Router offline decision, actual draft and both V1 prompts");
  await r.send("/osa feedback T1 请保留暂停按钮",()=>a().phase==="paused");
  await r.send("/osa run T1",()=>a().delivery?.version==="V2");
  assert.match(read(file),/反馈：请保留暂停按钮/);
  await r.send("/osa show T1","accept T1 V2");
  await r.send("/osa accept T1 V1","请核对当前待验收版本");
  assert.equal(a().phase,"review");
  await x.close();
  assert.equal(a().presence,"offline");
  assert.equal(b().presence,"online");
  x=await open("worker","T1");
  await x.send("/osa show T1",s=>s.includes(original)&&s.includes("accept T1 V2"));
  assert.equal(a().session.id,original);
  console.log("PASS obsolete V1 refused, A offline while B online, same A session and V2 on reopening");
  await r.send("/osa accept T1 V2",()=>a().phase==="accepted");
  await r.send("/osa accept T2 V1",()=>b().phase==="accepted");
  await r.send("/osa list",s=>(s.match(/已验收/g)||[]).length>=2);
  for(const t of [x,y,r]) await t.close();
  call("start","stop");
  assert.equal(JSON.parse(call("start","status")).online,false);
  const first=call("channels","all");
  assert.match(first,/unknown/);
  const post=join(home,"m4-simulated-post.json"), before=read(post);
  const second=call("channels","all");
  assert.match(second,/local-post-1/);
  assert.equal(read(post),before);
  assert.equal(cli("list").length,3);
  call("result","-Save");
  const reports=readdirSync(home).filter(f=>/^acceptance-.*\.md$/.test(f));
  assert.equal(reports.length,1);
  const ticks=read(join(home,reports[0])).split("## 我的判断")[0].match(/^- \[x\].+$/gm);
  assert.equal(ticks.length,8);
  console.log("PASS offline replay, unchanged post, 3 tickets, saved report\n"+ticks.join("\n"));
  cli("feedback","T1","明天再加横屏说明");
  const late=a();
  console.log("After late feedback:",late.phase,"delivery",late.delivery,"reason",late.reason);
  assert.equal(late.delivery,null);
  assert.equal(late.pending.length,0);
  assert(cli("history","T1").some(e=>e.action==="accept"&&e.detail.version==="V2"));
  r=await open("resume");
  const overview=await r.send("/osa list",s=>s.includes("T1")&&s.includes("T2")&&s.includes("T3"));
  assertFollowUp(overview,3);
  await r.send("/osa show T1","已撤下当前交付");
  await r.close();
  call("start","stop");
  const reopened=cli("reopen","T1");
  assert.equal(reopened.writable,false);
  assert.equal(reopened.phase,"paused");
  assert.equal(reopened.feedback.at(-1).text,"明天再加横屏说明");
  assert.equal(b().phase,"accepted");
  console.log("PASS V2 acceptance retained in history, explicit reopen paused with no write grant, T2 still accepted");
  cli("grant","T1","layout.txt");
  cli("run","T1");
  assert.equal(a().presence,"offline");
  assert.equal(a().pending.length,1);
  assert.equal(JSON.parse(call("start","status")).online,false);
  x=await open("worker","T1");
  await x.send("/osa show T1",()=>a().delivery?.version==="V3");
  assert.equal(a().session.id,original);
  assert.match(read(file),/明天再加横屏说明/);
  await x.close();
  cli("accept","T1","V3");
  assert.deepEqual(cli("history","T1").filter(e=>e.action==="accept").map(e=>e.detail.version),["V2","V3"]);
  console.log("PASS offline queue resumed on Worker open, V3 contains new feedback, distinct V2/V3 acceptances");
  // Compare the small dashboard with a busy one. Capture the list before opening details.
  call("start","stop");
  for(let i=1;i<=6;i++) cli("new","research","后续调查 "+i);
  cli("feedback","T1","补充竖屏说明");
  assert.equal(cli("list").length,9);
  assert.equal(a().delivery,null);
  assert.equal(a().pending.length,0);
  r=await open("resume");
  const busy=await r.send("/osa list",s=>s.includes("练习页面布局")&&s.includes("后续调查"));
  assertFollowUp(busy,9);
  await r.send("/osa show T1",s=>s.includes("已撤下当前交付")&&s.includes("补充竖屏说明"));
  await r.close();
  console.log("PASS details retain late feedback on the busy dashboard");
} finally {
  for(const {tty} of terms) if(tty.pid()) tty.kill();
  await Promise.allSettled(terms.map(t=>t.done));
  if(existsSync(join(home,"run.json"))) call("start","stop");
}
