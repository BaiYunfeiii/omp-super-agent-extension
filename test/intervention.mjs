// Windows. Real product commands and two independent OMP terminals. The loopback
// model records the active system instructions separately from prior dialogue.
import assert from "node:assert/strict";
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {stripVTControlCharacters} from "node:util";
import {PtySession} from "../.runtime/node_modules/@oh-my-pi/pi-natives/native/index.js";

const bun=process.execPath,repo=resolve(import.meta.dir,".."),osa=join(repo,"bin/osa.mjs");
if(process.argv[2]!=="--host") {
  const temp=resolve(tmpdir()),root=mkdtempSync(join(temp,"osa-intervention-"));
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(path|pathext|systemroot|systemdrive|windir|comspec)$/i.test(key)));
  Object.assign(env,{
    HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root,
    XDG_CONFIG_HOME:root,XDG_DATA_HOME:root,XDG_CACHE_HOME:root,TERM:"xterm-256color",
    PI_CODING_AGENT_DIR:join(root,"profile"),OMP_DAEMON_DIR:join(root,"daemon"),
    OMP_DAEMON_IDLE_EXIT_GRACE_MS:"250",PI_NOTIFICATIONS:"off",PI_NO_TITLE:"1",
    OSA_HOME:join(root,"state"),OSA_OMP_CLI:join(repo,"demo/omp.mjs"),
    HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1",
    GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:join(root,"empty"),
  });
  try {
    process.exitCode=await Bun.spawn([bun,import.meta.path,"--host"],{
      cwd:root,env,stdout:"inherit",stderr:"inherit",
    }).exited;
  } finally {
    assert.ok(dirname(root)===temp && basename(root).startsWith("osa-intervention-"));
    for(let i=0;;i++){
      try {rmSync(root,{recursive:true,force:true});break;}
      catch(e){
        if(i>=60 || !["EPERM","EBUSY","ENOTEMPTY","EACCES"].includes(e.code)) throw e;
        await Bun.sleep(250);
      }
    }
  }
} else await exercise();

async function exercise() {
  const root=process.cwd(),profile=process.env.PI_CODING_AGENT_DIR;
  assert.equal(root,process.env.HOME);
  const dir=join(root,"project"),file=join(dir,"choice.txt");
  const marker="PREFERENCE_CASE_741",steps=[],terminals=[];
  let failure;
  const tool=(action,text)=>({tool_calls:[{index:0,id:"fixture"+steps.length,type:"function",
    function:{name:"osa_work",arguments:JSON.stringify({action,text:typeof text==="string"?text:JSON.stringify(text)})}}]});
  const server=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req) {
    if(!new URL(req.url).pathname.endsWith("/chat/completions")) return new Response(null,{status:404});
    try {
      const {messages,tools}=await req.json();
      const system=JSON.stringify(messages.filter(m=>["system","developer"].includes(m.role)));
      const last=messages.at(-1),body=JSON.stringify(last.content);
      const router=tools?.some(t=>t.function?.name==="osa_route");
      const auxiliary=body.includes("Compress into one routing hint") && body.includes("Skill: osa");
      if(!auxiliary) {
        assert.ok(system.includes("ASK_GUIDANCE"),"missing active guidance after "+(steps.at(-1)??"startup"));
        const removed=steps.includes("withdrawn") || (last.role==="user" && body.includes("CHECK_REMOVAL"));
        assert.equal(system.includes(marker),!removed,"unexpected project guidance after "+(steps.at(-1)??"startup"));
      }
      let delta;
      if(auxiliary) {
        delta={content:"Coordinate OSA tickets"};
      } else if(router) {
        assert.match(body,/ROUTER_CHECK/);
        steps.push("router");delta={content:"ROUTER_CONFIRMED"};
      } else if(last.role==="tool") {
        switch(steps.at(-1)) {
          case "ask":
            steps.push("waiting");delta={content:"QUESTION_SAVED"};break;
          case "held":
            assert.equal(existsSync(file),false);
            steps.push("denied");delta={content:"HOLD_PRESERVED"};break;
          case "released":
            delta={content:"BLOCK_SAVED"};break;
          case "reevaluate":
            assert.equal(existsSync(file),false);
            steps.push("unblock");delta=tool("unblock","The supplied baseline confirms the required dimensions.");break;
          case "unblock":
            steps.push("implement");delta=tool("write",{path:"choice.txt",content:"chosen A"});break;
          case "implement":
            assert.equal(readFileSync(file,"utf8"),"chosen A");
            steps.push("report");
            delta=tool("report",{summary:"Applied A",checks:"Read back choice.txt",files:["choice.txt"]});break;
          case "report":
            steps.push("done");delta={content:"HANDOFF_DONE"};break;
          default: throw Error("unexpected tool result");
        }
      } else if(body.includes("STATUS_DURING_HOLD")) {
        assert.ok(system.includes(marker),"Worker direct chat missing project guidance");
        steps.push("held");delta=tool("write",{path:"choice.txt",content:"premature"});
      } else if(body.includes("CHECK_REMOVAL")) {
        assert.ok(!system.includes(marker),"withdrawn project guidance still active");
        steps.push("withdrawn");delta={content:"GUIDANCE_WITHDRAWN"};
      } else {
        assert.match(body,/OSA_WORK/);
        if(steps.at(-1)==="router") {
          steps.push("ask");
          delta=tool("ask","A keeps existing navigation. B changes it. I recommend A for compatibility. Which layout?");
        } else if(steps.at(-1)==="withdrawn") {
          assert.match(body,/选择A/);
          assert.ok(!system.includes(marker));
          steps.push("released");delta=tool("block","Checked local notes but the required layout dimensions are missing.");
        } else {
          assert.match(body,/BASELINE_320/);
          steps.push("reevaluate");delta=tool("write",{path:"choice.txt",content:"premature review"});
        }
      }
      const part=(delta,finish_reason=null)=>"data: "+JSON.stringify({
        id:"fixture",object:"chat.completion.chunk",created:1,model:"local",choices:[{index:0,delta,finish_reason}],
      })+"\n\n";
      return new Response(part({role:"assistant"})+part(delta,delta.tool_calls?"tool_calls":"stop")+"data: [DONE]\n\n",
        {headers:{"Content-Type":"text/event-stream"}});
    } catch(error) {
      failure??=error;
      return new Response("fixture failed",{status:400});
    }
  }});
  process.env.OSA_DEMO_ORIGIN=server.url.origin;
  function json(args,p) {
    const result=Bun.spawnSync([bun,...args],{stdin:p?Buffer.from(JSON.stringify(p)):"ignore",timeout:20000});
    assert.equal(result.exitCode,0,String(result.stderr));
    return JSON.parse(String(result.stdout));
  }
  const cli=(op,p={})=>json([osa,op,"-"],p);
  const show=()=>cli("show",{id:"T1"});
  function guidance(value) {
    const p={scope:"project",project:"music",patch:{askGuidance:value}};
    const preview=cli("policy.preview",p);
    cli("policy.apply",{...p,expectedVersion:preview.version,expectedImpact:preview.impact});
  }
  async function open(...args) {
    const tty=new PtySession();
    let tail="",ended;
    const exit=tty.startArgv({application:bun,cwd:root,cols:150,rows:44,timeoutMs:150000,args:[osa,...args]},
      (err,s)=>{tail=(tail+(err||s)).slice(-20000);}).then(r=>ended=r);
    terminals.push({tty,exit});
    async function wait(label,condition) {
      const end=Date.now()+35000;
      while(!(condition?condition():stripVTControlCharacters(tail).includes(label))) {
        if(failure) throw failure;
        if(ended || Date.now()>end) throw Error(label+" "+JSON.stringify({steps,ended,tail:stripVTControlCharacters(tail).slice(-1200)}));
        await Bun.sleep(120);
      }
    }
    const send=line=>{tail="";tty.write(line+"\r");};
    await wait(args[0]==="router"?"Router":"Worker");
    await Bun.sleep(400);
    return {wait,send,async close(){send("/quit");assert.equal((await exit).exitCode,0);}};
  }
  try {
    mkdirSync(profile);mkdirSync(dir);
    writeFileSync(join(profile,"config.yml"),JSON.stringify({
      startup:{setupWizard:false,checkUpdate:false},update:{auto:false},composer:{predictions:false},
      spelling:{autocomplete:"off"},mcp:{shared:false,enableProjectConfig:false},
      modelRoles:{default:"fixture/local"},task:{crossInstance:false},retry:{enabled:false},
    }));
    writeFileSync(join(profile,"models.yml"),JSON.stringify({providers:{fixture:{
      api:"openai-completions",baseUrl:server.url.origin+"/v1",apiKey:"local-fixture",
      models:[{id:"local",name:"Local",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
    }}}));
    cli("project",{name:"music",root:dir});
    guidance(marker+" 本项目沿用现有间距，涉及导航改变时先问我。");
    cli("create",{project:"music",goal:"Choose layout first"});
    cli("grant",{id:"T1",path:"choice.txt"});
    const r=await open("router","--standalone");
    r.send("ROUTER_CHECK");
    await r.wait("ROUTER_CONFIRMED");
    await r.close();
    let w=await open("worker","T1");
    cli("run",{id:"T1"});
    await w.wait("QUESTION_SAVED");
    const q=show().question.id;
    w.send("/osa hold-answer T1 "+q+" 选择A");
    await w.wait("hold persisted",()=>!!show().hold?.id);
    const held=show(),hold=held.hold.id;
    assert.equal(held.question,null);
    assert.equal(held.decisions.at(-1).text,"选择A");
    assert.equal(held.decisions.at(-1).continue,false);
    assert.equal(held.decisions.at(-1).source,"worker-terminal");
    assert.equal(held.pending.length,0);
    assert.ok(held.writable);
    w.send("STATUS_DURING_HOLD");
    await w.wait("HOLD_PRESERVED");
    assert.equal(show().hold.id,hold);
    assert.equal(existsSync(file),false);
    console.log("PASS both roles received ASK_GUIDANCE, held choice persisted without wake, direct chat could not write");
    guidance(null);
    w.send("CHECK_REMOVAL");
    await w.wait("GUIDANCE_WITHDRAWN");
    assert.equal(show().hold.id,hold);
    console.log("PASS project guidance present in Worker chat and absent in next active instructions immediately after withdrawal");
    const lease=json([join(repo,".runtime/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js"),
      "session","lease","--json","--",held.session.id]);
    if(lease.unknown.includes(held.session.id)) {
      console.log("LIMIT lease unknown, cannot verify reopening here");
    } else {
      assert.ok(lease.held.includes(held.session.id));
      await w.close();
      w=await open("worker","T1");
      assert.equal(show().session.id,held.session.id);
      assert.equal(show().hold.id,hold);
      assert.equal(show().pending.length,0);
      assert.equal(existsSync(file),false);
      console.log("PASS reopening original session retained hold and issued no work");
    }
    w.send("/osa resume T1 "+hold);
    await w.wait("technical blocker",()=>!!show().block?.id);
    const blocked=show();
    assert.ok(!blocked.hold && blocked.block.id);
    assert.equal(existsSync(file),false);
    w.send("/osa clue T1 "+blocked.block.id+" BASELINE_320");
    await w.wait("HANDOFF_DONE");
    await w.close();
    if(failure) throw failure;
    const result=show();
    assert.ok(!result.hold);
    assert.ok(!result.block);
    assert.equal(result.phase,"review");
    assert.equal(result.pending.length,0);
    assert.equal(readFileSync(file,"utf8"),"chosen A");
    const history=cli("history",{id:"T1"});
    for(const name of ["resume","block","clue","unblock","write","report"])
      assert.equal(history.filter(row=>row.action===name).length,1,name);
    assert.ok(history.some(row=>row.action==="unblock" && row.detail.evidence?.includes("baseline")));
    const turns=readFileSync(result.session.file,"utf8").split(/\r?\n/).filter(Boolean)
      .map(line=>JSON.parse(line).message).filter(m=>m?.role==="user");
    const jobs=turns.filter(m=>JSON.stringify(m.content).includes("OSA_WORK"));
    const chats=turns.filter(m=>/STATUS_DURING_HOLD|CHECK_REMOVAL/.test(JSON.stringify(m.content)));
    assert.equal(jobs.length,3);
    assert.ok(jobs.every(m=>m.attribution==="agent"),"queued work lost agent attribution");
    assert.equal(chats.length,2);
    assert.ok(chats.every(m=>m.attribution==="user"),"typed chat lost human attribution");
    console.log("PASS transcript distinguishes three agent dispatches from two operator chat inputs");
    assert.deepEqual(steps,["router","ask","waiting","held","denied","withdrawn","released",
      "reevaluate","unblock","implement","report","done"]);
    console.log("PASS explicit release, blocked diagnosis, read-only clue review, evidence-backed unblock, one write and review",result.delivery.version);
  } finally {
    for(const {tty} of terminals) if(tty.pid()) tty.kill();
    await Promise.allSettled(terminals.map(t=>t.exit));
    server.stop(true);
  }
}
