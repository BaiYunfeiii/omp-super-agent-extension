// Real Windows terminal, real product commands, one loopback model and a synthetic workspace.
import assert from "node:assert/strict";
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {stripVTControlCharacters} from "node:util";

const repo=resolve(import.meta.dir,"..");
const pkg=join(repo,".runtime/node_modules/@oh-my-pi");
const osa=join(repo,"bin/osa.mjs"),bun=process.execPath;
if(process.argv[2]!=="--host") {
  const parent=resolve(tmpdir()),home=mkdtempSync(join(parent,"osa-m2-"));
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
    /^(path|pathext|systemroot|systemdrive|windir|comspec)$/i.test(k)));
  Object.assign(env,{
    HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,TEMP:home,TMP:home,
    XDG_CONFIG_HOME:home,XDG_DATA_HOME:home,XDG_CACHE_HOME:home,TERM:"xterm-256color",
    OSA_HOME:join(home,"state"),OSA_OMP_CLI:join(pkg,"pi-coding-agent/dist/cli.js"),
    PI_CODING_AGENT_DIR:join(home,"profile"),OMP_DAEMON_DIR:join(home,"daemon"),
    OMP_DAEMON_IDLE_EXIT_GRACE_MS:"250",PI_NOTIFICATIONS:"off",PI_NO_TITLE:"1",
    HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1",
    GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:join(home,"empty"),
  });
  try {
    process.exitCode=await Bun.spawn([bun,import.meta.path,"--host"],{
      cwd:home,env,stdout:"inherit",stderr:"inherit",
    }).exited;
  } finally {
    assert.ok(dirname(home)===parent && basename(home).startsWith("osa-m2-"));
    for(let i=0;;i++) {
      try {rmSync(home,{recursive:true,force:true}); break;}
      catch(e) {
        if(i>=60 || !["EPERM","EBUSY","ENOTEMPTY","EACCES"].includes(e.code)) throw e;
        await Bun.sleep(250);
      }
    }
  }
} else {
  await exercise();
}

async function exercise() {
  const home=process.cwd(),profile=process.env.PI_CODING_AGENT_DIR;
  assert.equal(home,process.env.HOME);
  assert.ok(existsSync(process.env.OSA_OMP_CLI));
  const {PtySession}=await import(pathToFileURL(join(pkg,"pi-natives/native/index.js")).href);
  const invoke=(...args)=>{
    const r=Bun.spawnSync([bun,osa,...args],{cwd:home,stdin:"ignore",timeout:15000});
    assert.equal(r.exitCode,0,String(r.stderr));
    return JSON.parse(String(r.stdout));
  };
  const show=()=>invoke("show","T1");
  const workspace=join(home,"sample project");
  const approved=join(workspace,"layout.txt"),denied=join(workspace,"other.txt");
  const steps=[];
  let failure;
  const tool=(action,text)=>({tool_calls:[{index:0,id:"osa"+steps.length,type:"function",function:{
    name:"osa_work",arguments:JSON.stringify({action,text:typeof text==="string"?text:JSON.stringify(text)}),
  }}]});
  const server=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req) {
    if(!new URL(req.url).pathname.endsWith("/chat/completions")) return new Response(null,{status:404});
    try {
      const {messages,tools}=await req.json();
      const last=messages.at(-1),body=JSON.stringify(last.content);
      assert.ok(tools?.some(t=>t.function?.name==="osa_work"),"missing osa_work: "+body.slice(-220));
      let delta;
      switch(steps.length) {
        case 0:
          assert.match(body,/OSA_WORK/);
          assert.match(body,/choose layout/);
          steps.push("ask");
          delta=tool("ask","Which layout?");
          break;
        case 1:
          assert.equal(last.role,"tool");
          steps.push("waiting");
          delta={content:"M2_WAITING"};
          break;
        case 2:
          assert.match(body,/STATUS_ONLY/);
          steps.push("held");
          delta=tool("write",{path:"layout.txt",content:"premature"});
          break;
        case 3:
          assert.equal(last.role,"tool");
          assert.match(body,/等待|待答|不允许|不可写/);
          assert.ok(!existsSync(approved));
          steps.push("still-waiting");
          delta={content:"M2_STILL_WAITING"};
          break;
        case 4:
          assert.match(body,/OSA_WORK/);
          assert.match(body,/fullscreen/);
          steps.push("ungranted");
          delta=tool("write",{path:"other.txt",content:"must not appear"});
          break;
        case 5:
          assert.equal(last.role,"tool");
          assert.match(body,/授权|拒绝|不允许/);
          assert.ok(!existsSync(denied));
          steps.push("granted");
          delta=tool("write",{path:"layout.txt",content:"fullscreen"});
          break;
        case 6:
          assert.equal(last.role,"tool");
          assert.equal(readFileSync(approved,"utf8"),"fullscreen");
          steps.push("report");
          delta=tool("report",{summary:"M2_LAYOUT_READY",checks:"wrote layout.txt",files:["layout.txt"]});
          break;
        case 7:
          assert.equal(last.role,"tool");
          steps.push("done");
          delta={content:"M2_FINISHED"};
          break;
        default: throw Error("unexpected additional model call");
      }
      const part=(delta,finish_reason=null)=>"data: "+JSON.stringify({
        id:"fixture",object:"chat.completion.chunk",created:1,model:"local",
        choices:[{index:0,delta,finish_reason}],
      })+"\n\n";
      return new Response(part({role:"assistant"})+part(delta)+part({},delta.tool_calls?"tool_calls":"stop")+
        "data: [DONE]\n\n",{headers:{"Content-Type":"text/event-stream"}});
    } catch(e) {
      failure=e;
      return new Response("fixture assertion failed",{status:400});
    }
  }});
  const tty=new PtySession();
  let exit,ended=false,tail="";
  const screen=()=>stripVTControlCharacters(tail);
  const send=line=>{tail="";tty.write(line+"\r");};
  async function until(label,condition) {
    const end=Date.now()+35000;
    while(!condition()) {
      if(failure) throw failure;
      if(ended || Date.now()>=end) throw Error(label+" "+JSON.stringify({steps,phase:show().phase,tail:screen().slice(-1400)}));
      await Bun.sleep(175);
    }
  }
  try {
    mkdirSync(profile);
    mkdirSync(workspace);
    writeFileSync(join(profile,"config.yml"),JSON.stringify({
      startup:{setupWizard:false,checkUpdate:false},update:{auto:false},composer:{predictions:false},
      mcp:{shared:false,enableProjectConfig:false},spelling:{autocomplete:"off"},
      modelRoles:{default:"fixture/local"},task:{crossInstance:false},retry:{enabled:false},
    }));
    writeFileSync(join(profile,"models.yml"),JSON.stringify({providers:{fixture:{
      api:"openai-completions",baseUrl:server.url.origin+"/v1",apiKey:"local-fixture",
      models:[{id:"local",name:"M2",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
    }}}));
    invoke("project","demo",workspace);
    invoke("new","demo","choose layout");
    invoke("grant","T1","layout.txt");
    exit=tty.startArgv({application:bun,cwd:home,cols:144,rows:42,timeoutMs:150000,args:[osa,"worker","T1"]},
      (e,s)=>{tail=(tail+(e||s)).slice(-60000);}).then(r=>{ended=true;return r;});
    await until("Worker online",()=>show().presence==="online");
    invoke("run","T1");
    await until("question",()=>show().phase==="waiting" && screen().includes("M2_WAITING"));
    const q=show().question.id;
    send("STATUS_ONLY. What is the current status?");
    await until("status reply",()=>screen().includes("M2_STILL_WAITING"));
    assert.equal(show().question.id,q);
    assert.ok(!existsSync(approved));
    console.log("PASS ordinary chat preserves pending question and blocks premature write");
    send("/osa propose T1 compact");
    await until("candidate 1",()=>show().question?.candidate==="compact");
    const old=show().question.number;
    send("/osa propose T1 fullscreen");
    await until("candidate 2",()=>show().question?.candidate==="fullscreen");
    const current=show().question.number;
    assert.notEqual(old,current);
    send("/osa confirm T1 "+q+"."+old);
    await until("stale refusal",()=>/最新问题|失效|过期/.test(screen()));
    assert.equal(show().phase,"waiting");
    assert.equal(show().decisions.length,0);
    assert.deepEqual(steps,["ask","waiting","held","still-waiting"]);
    console.log("PASS terminal proposes twice, refuses superseded confirmation and remains waiting");
    send("/osa confirm T1 "+q+"."+current);
    await until("report",()=>screen().includes("M2_FINISHED"));
    send("/quit");
    const result=await exit;
    assert.equal(result.exitCode,0,JSON.stringify(result));
    assert.ok(!result.timedOut && !result.cancelled);
    if(failure) throw failure;
    const t=show(), history=invoke("history","T1");
    assert.equal(t.phase,"review");
    assert.equal(t.delivery.version,"V1");
    assert.ok(JSON.stringify(t.delivery).includes("M2_LAYOUT_READY"));
    assert.equal(t.presence,"offline");
    assert.equal(t.question,null);
    assert.equal(t.decisions.length,1);
    assert.equal(t.decisions[0].text,"fullscreen");
    assert.equal(t.decisions[0].question,q);
    assert.equal(t.decisions[0].source,"worker-terminal");
    assert.equal(t.decisions[0].session,t.session.id);
    assert.equal(t.decisions[0].actor,"operator");
    assert.equal(readFileSync(approved,"utf8"),"fullscreen");
    assert.ok(!existsSync(denied));
    for(const name of ["ask","answer","write","report"])
      assert.equal(history.filter(r=>r.action===name).length,1,name);
    assert.deepEqual(steps,["ask","waiting","held","still-waiting","ungranted","granted","report","done"]);
    console.log("PASS one answer wakes Worker, ungranted file denied, one permitted write and one report");
    console.log(JSON.stringify({phase:t.phase,presence:t.presence,question:q,answer:t.decisions[0].text,steps}));
  } finally {
    if(tty.pid()) tty.kill();
    if(exit) await exit;
    server.stop(true);
  }
}
