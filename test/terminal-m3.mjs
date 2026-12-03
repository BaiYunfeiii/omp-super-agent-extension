// Windows ConPTY. Damage only this run's synthetic, closed OMP transcript.
import assert from "node:assert/strict";
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve,sep} from "node:path";
import {pathToFileURL} from "node:url";
import {stripVTControlCharacters} from "node:util";

const repo=resolve(import.meta.dir,".."),pkg=join(repo,".runtime/node_modules/@oh-my-pi");
const bun=process.execPath;
const read=file=>readFileSync(file,"utf8");
if(process.argv[2]!=="--host") {
  const parent=realpathSync.native(tmpdir()),home=mkdtempSync(join(parent,"osa-m3-"));
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
    /^(path|pathext|systemroot|systemdrive|windir|comspec)$/i.test(k)));
  Object.assign(env,{
    HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,TMP:home,TEMP:home,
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
    assert.ok(dirname(home)===parent && basename(home).startsWith("osa-m3-"));
    rmSync(home,{recursive:true,force:true,maxRetries:30,retryDelay:125});
  }
} else {
  await exercise();
}

async function exercise() {
  const home=realpathSync.native(process.cwd()),profile=process.env.PI_CODING_AGENT_DIR;
  assert.ok(home===process.env.HOME && basename(home).startsWith("osa-m3-") && profile===join(home,"profile"));
  const {PtySession}=await import(pathToFileURL(join(pkg,"pi-natives/native/index.js")).href);
  const osa=join(home,"package/bin/osa.mjs");
  function command(args,{input,cwd=home,deny=false}={}) {
    const result=Bun.spawnSync(args,{cwd,stdin:input ? Buffer.from(JSON.stringify(input)) : "ignore",timeout:20000});
    assert.equal(result.exitCode,deny ? 1 : 0,String(result.stderr));
    return String(deny ? result.stderr : result.stdout).trim();
  }
  const archive=join(home,"release.tgz");
  command([bun,"pm","pack","--ignore-scripts","--filename",archive],{cwd:repo});
  command(["tar.exe","-xf",archive]);
  const cli=(op,input,deny=false)=>JSON.parse(command([bun,osa,op,"-"],{input,deny}));
  const id="T1",show=()=>cli("show",{id});
  const calls=[];
  const model=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req) {
    if(!req.url.endsWith("/chat/completions")) return new Response(null,{status:404});
    const {messages}=await req.json();
    calls.push(JSON.stringify(messages.at(-1).content));
    const reply=calls.length===1 ? "M3_SEED_SAVED" : "M3_HANDOFF_RECEIVED";
    const chunk=(delta,finish_reason=null)=>"data: "+JSON.stringify({
      id:"fixture",object:"chat.completion.chunk",created:1,model:"local",choices:[{index:0,delta,finish_reason}],
    })+"\n\n";
    return new Response(chunk({role:"assistant"})+chunk({content:reply})+chunk({},"stop")+"data: [DONE]\n\n",
      {headers:{"Content-Type":"text/event-stream"}});
  }});
  const terminals=[];
  function open() {
    const tty=new PtySession();
    let tail="",ended;
    const exit=tty.startArgv({application:bun,cwd:home,cols:140,rows:40,timeoutMs:120000,args:[osa,"worker",id]},
      (error,s)=>{tail=(tail+(error||s)).slice(-12000);}).then(result=>ended=result);
    terminals.push({tty,exit});
    const screen=()=>stripVTControlCharacters(tail);
    return {
      send:line=>tty.write(line+"\r"),
      async wait(label,check=()=>screen().includes(label)) {
        const end=Date.now()+30000;
        while(!check()) {
          if(ended || Date.now()>end) throw Error(label+" "+JSON.stringify({ended,tail:screen().slice(-1200)}));
          await Bun.sleep(150);
        }
      },
      async close() {
        tty.write("/quit\r");
        const result=await exit;
        assert.equal(result.exitCode,0,JSON.stringify(result));
        assert.ok(!result.timedOut && !result.cancelled);
      },
    };
  }
  try {
    mkdirSync(profile);
    writeFileSync(join(profile,"config.yml"),JSON.stringify({
      startup:{setupWizard:false,checkUpdate:false},update:{auto:false},composer:{predictions:false},
      mcp:{shared:false,enableProjectConfig:false},spelling:{autocomplete:"off"},
      modelRoles:{default:"fixture/local"},task:{crossInstance:false},retry:{enabled:false},
    }));
    writeFileSync(join(profile,"models.yml"),JSON.stringify({providers:{fixture:{
      api:"openai-completions",baseUrl:model.url.origin+"/v1",apiKey:"local-fixture",
      models:[{id:"local",name:"M3",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
    }}}));
    const root=join(home,"fixture");
    mkdirSync(root);
    cli("project",{name:"demo",root});
    const goal="Inspect layout only", question="Which layout should be previewed?";
    cli("create",{project:"demo",goal,workspace:"current"});
    const original=open();
    await original.wait("first binding",()=>show().presence==="online");
    original.send("Remember the layout ticket.");
    await original.wait("M3_SEED_SAVED");
    const old=show().session;
    await original.wait("persisted seed",()=>existsSync(old.file) && read(old.file).includes("M3_SEED_SAVED"));
    await original.close();
    const waiting=cli("ask",{id,text:question});
    assert.equal(waiting.phase,"waiting");
    assert.equal(waiting.question.text,question);
    const lease=JSON.parse(command([bun,process.env.OSA_OMP_CLI,"session","lease","--json","--",old.id]));
    assert.equal(lease.held.length,0);
    const oldFile=realpathSync.native(old.file);
    assert.ok(oldFile.startsWith(realpathSync.native(profile)+sep));
    const checkJournal=(file,sid)=>{
      const events=read(file).split(/\r?\n/).filter(Boolean).map(JSON.parse);
      const headers=events.filter(e=>e.type==="session");
      assert.equal(headers.length,1);
      assert.equal(headers[0].id,sid);
      assert.equal(realpathSync.native(headers[0].cwd),show().dir);
      assert.ok(events.some(e=>e.type==="message"));
      console.log("PASS journal begins",events.slice(0,2).map(e=>e.type),"with matching session, directory and message history");
    };
    checkJournal(oldFile,old.id);
    const damage='{"fixture_broken":';
    writeFileSync(oldFile,damage);
    const denied=()=>command([bun,osa,"worker",id],{deny:true});
    const refusal=denied();
    assert.equal(show().session.id,old.id);
    assert.equal(calls.length,1);
    if(lease.unknown.includes(old.id)) {
      assert.match(refusal,/占用|未知|lease/);
      console.log("PASS unknown lease cannot resume. SKIP authorized handoff until lease can be queried.");
      return;
    }
    assert.match(refusal,/handoff\.preview/);
    assert.equal(show().presence,"offline");
    console.log("PASS damaged history refused, original binding retained");
    const preview=cli("handoff.preview",{id});
    assert.ok(Number.isInteger(preview.rev) && preview.digest);
    const approval={id,rev:preview.rev,digest:preview.digest,reason:"Verified fixture exit and original working directory"};
    cli("handoff",{...approval,digest:"obsolete"},true);
    assert.equal(show().session.id,old.id);
    cli("handoff",approval);
    assert.equal(calls.length,1);
    const next=open();
    await next.wait("M3_HANDOFF_RECEIVED");
    await next.wait("durable binding",()=>{
      const t=show();
      return !t.handoff && t.session.id!==old.id && existsSync(t.session.file) &&
        read(t.session.file).includes("M3_HANDOFF_RECEIVED");
    });
    await next.close();
    const t=show();
    assert.equal(t.id,id);
    assert.equal(t.dir,waiting.dir);
    assert.equal(t.phase,"waiting");
    assert.deepEqual(t.question,waiting.question);
    assert.equal(t.writable,false);
    assert.ok(!t.handoff);
    assert.notEqual(t.session.id,old.id);
    assert.equal(calls.length,2);
    for(const fact of ["OSA_HANDOFF",old.id,goal,question,waiting.question.id,waiting.mandate]) {
      assert.ok(calls[1].includes(fact),"missing handoff fact "+fact);
      assert.ok(read(t.session.file).includes(fact),"missing persisted fact "+fact);
    }
    assert.equal(read(oldFile),damage);
    checkJournal(t.session.file,t.session.id);
    const entries=read(t.session.file).split(/\r?\n/).filter(Boolean).map(JSON.parse);
    const factIndex=entries.findIndex(e=>e.type==="custom_message" && e.customType==="osa-handoff");
    assert.ok(factIndex>=0);
    assert.ok(entries.slice(factIndex+1).some(e=>e.message?.role==="assistant" &&
      e.message.stopReason==="stop" && e.message.content.some(c=>c.text==="M3_HANDOFF_RECEIVED")));
    assert.ok(JSON.stringify(cli("history",{id})).includes(old.id));
    console.log("PASS stale approval refused, approved handoff saved one new session and preserved Q, scope and history");
    const resumed=open();
    await resumed.wait("M3_HANDOFF_RECEIVED");
    assert.equal(show().session.id,t.session.id);
    await resumed.close();
    assert.equal(calls.length,2,"handoff must not repeat");
    assert.deepEqual(show().question,waiting.question);
    console.log("PASS exact replacement session resumes without replay; model calls=2, pending question retained");
  } finally {
    for(const {tty} of terminals) if(tty.pid()) tty.kill();
    await Promise.allSettled(terminals.map(t=>t.exit));
    model.stop(true);
  }
}
