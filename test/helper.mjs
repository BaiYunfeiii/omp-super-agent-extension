// Real package, native task and read tools, synthetic project, Windows ConPTY.
import assert from "node:assert/strict";
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,readdirSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve,sep} from "node:path";
import {pathToFileURL} from "node:url";
import {stripVTControlCharacters} from "node:util";

const repo=resolve(import.meta.dir,".."),pkg=join(repo,".runtime/node_modules/@oh-my-pi");
const bun=process.execPath;
const read=file=>readFileSync(file,"utf8");
const single=process.argv.includes("--single");
if(process.argv[2]!=="--host") {
  const parent=realpathSync.native(tmpdir()),home=mkdtempSync(join(parent,"osa-helper-"));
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
    process.exitCode=await Bun.spawn([bun,import.meta.path,"--host",...(single?["--single"]:[])],{
      cwd:home,env,stdout:"inherit",stderr:"inherit",
    }).exited;
  } finally {
    assert.ok(dirname(home)===parent && basename(home).startsWith("osa-helper-"));
    for(let i=0;;i++) {
      try { rmSync(home,{recursive:true,force:true}); break; }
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
  const home=realpathSync.native(process.cwd()),profile=process.env.PI_CODING_AGENT_DIR;
  assert.ok(home===process.env.HOME && basename(home).startsWith("osa-helper-") && profile===join(home,"profile"));
  const {PtySession}=await import(pathToFileURL(join(pkg,"pi-natives/native/index.js")).href);
  const osa=join(home,"package/bin/osa.mjs");
  function command(args,{input,cwd=home}={}) {
    const result=Bun.spawnSync(args,{cwd,stdin:input ? Buffer.from(JSON.stringify(input)) : "ignore",timeout:20000});
    assert.equal(result.exitCode,0,String(result.stderr));
    return String(result.stdout).trim();
  }
  const archive=join(home,"release.tgz");
  command([bun,"pm","pack","--ignore-scripts","--filename",archive],{cwd:repo});
  command(["tar.exe","-xf",archive]);
  const cli=(op,input)=>JSON.parse(command([bun,osa,op,"-"],{input}));
  const show=id=>cli("show",{id});
  const workspace=join(home,"project");
  const fact="FACT_"+crypto.randomUUID();
  const steps=[];
  let failed;
  const call=(name,args)=>({tool_calls:[{index:0,id:"call"+steps.length,type:"function",
    function:{name,arguments:JSON.stringify(args)}}]});
  const model=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req) {
    if(!req.url.endsWith("/chat/completions")) return new Response(null,{status:404});
    try {
      const {messages,tools=[]}=await req.json();
      const names=tools.map(t=>t.function.name);
      const last=JSON.stringify(messages.at(-1).content);
      const first=JSON.stringify(messages.find(m=>m.role==="user")?.content);
      assert.ok(!JSON.stringify(messages).includes("OTHER_TICKET_SENTINEL"));
      let delta;
      if(first.includes("ORDINARY_CHAT")) {
        assert.ok(!names.includes("osa_work") && !names.includes("osa_route"));
        steps.push("ordinary");
        delta={content:"NORMAL_REPLY"};
      } else if(first.includes("HELPER_RESEARCH")) {
        console.log("child tools",names);
        assert.ok(names.includes("read") && names.every(n=>["read","yield"].includes(n)));
        if(!steps.includes("failed")) {
          steps.push("failed");
          return Response.json({error:{message:"fixture_child_failure",type:"invalid_request_error"}},{status:400});
        }
        if(messages.at(-1).role!=="tool") {
          steps.push("read");
          delta=call("read",{path:"evidence.txt"});
        } else {
          assert.ok(last.includes(fact),last.slice(0,400));
          steps.push("found");
          delta={content:"CHILD_OK "+fact};
        }
      } else {
        assert.ok(names.includes("osa_work") && names.includes("task"),"worker tools "+names);
        if(!steps.includes("second")) {
          const second=steps.includes("first");
          if(second) {
            assert.match(last,/failed/);
            assert.ok(last.includes("fixture_child_failure"),last.slice(0,400));
          }
          steps.push(second?"second":"first");
          const task={agent:"osa-scout",name:second?"Second":"First",
            task:"HELPER_RESEARCH Read evidence.txt and return its content.",solutionSpace:"fixed"};
          delta=call("task",single?task:{context:"Local read-only research. Keep files unchanged.",tasks:[task]});
        } else if(!steps.includes("report")) {
          assert.match(last,/completed/);
          assert.ok(last.includes(fact),last.slice(0,400));
          steps.push("report");
          delta=call("osa_work",{action:"report",text:JSON.stringify({
            summary:"Parent collected "+fact,checks:"Temporary helper read evidence.txt",files:["evidence.txt"],addressed:[],
          })});
        } else {
          steps.push("done");
          delta={content:"PARENT_DONE"};
        }
      }
      const part=(delta,finish_reason=null)=>"data: "+JSON.stringify({
        id:"fixture",object:"chat.completion.chunk",created:1,model:"local",choices:[{index:0,delta,finish_reason}],
      })+"\n\n";
      return new Response(part({role:"assistant"})+part(delta)+part({},delta.tool_calls?"tool_calls":"stop")+
        "data: [DONE]\n\n",{headers:{"Content-Type":"text/event-stream"}});
    } catch(error) {
      failed ??= error;
      return Response.json({error:{message:"fixture assertion failed"}},{status:400});
    }
  }});
  const terminals=[];
  function open(args) {
    const tty=new PtySession();
    let tail="",ended;
    const exit=tty.startArgv({application:bun,cwd:home,cols:140,rows:40,timeoutMs:120000,args},
      (error,s)=>{tail=(tail+(error||s)).slice(-12000);}).then(result=>ended=result);
    terminals.push({tty,exit});
    const screen=()=>stripVTControlCharacters(tail);
    return {
      send:line=>tty.write(line+"\r"),
      async wait(label,check=()=>screen().includes(label)) {
        const end=Date.now()+40000;
        while(!check()) {
          if(failed) throw failed;
          if(ended || Date.now()>end) throw Error(label+" "+JSON.stringify({steps,ended,tail:screen().slice(-1000)}));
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
      ...(single?{async:{enabled:false}}:{}),
      modelRoles:{default:"fixture/local"},task:{crossInstance:false,...(single?{workerThreads:0,batch:false}:{})},
      retry:{enabled:false},
    }));
    writeFileSync(join(profile,"models.yml"),JSON.stringify({providers:{fixture:{
      api:"openai-completions",baseUrl:model.url.origin+"/v1",apiKey:"local-fixture",
      models:[{id:"local",name:"Helper",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
    }}}));
    mkdirSync(workspace);
    const file=join(workspace,"evidence.txt");
    writeFileSync(file,fact);
    cli("project",{name:"demo",root:workspace});
    cli("create",{project:"demo",goal:"Investigate one file",mode:"existing"});
    cli("create",{project:"demo",goal:"OTHER_TICKET_SENTINEL",mode:"research"});
    cli("run",{id:"T2"});
    const original=show("T2");
    assert.equal(original.pending[0].state,"queued");

    const ordinary=open([process.env.OSA_OMP_CLI,"--extension",join(home,"package"),"--tools","read"]);
    await Bun.sleep(2200);
    ordinary.send("/osa list");
    await ordinary.wait("先输入 /osa router");
    ordinary.send("ORDINARY_CHAT");
    await ordinary.wait("NORMAL_REPLY");
    await ordinary.close();
    console.log("PASS ordinary top-level session remained unbound and could chat");

    const parent=open([osa,"worker","T1"]);
    await parent.wait("worker online",()=>show("T1").presence==="online");
    const sid=show("T1").session.id;
    cli("run",{id:"T1"});
    await parent.wait("PARENT_DONE");
    await parent.close();
    if(failed) throw failed;
    const t=show("T1");
    assert.equal(t.session.id,sid);
    assert.equal(t.assignments.length,1);
    assert.equal(t.phase,"review");
    assert.ok(t.delivery.summary.includes(fact));
    assert.equal(t.pending.length,0);
    const history=cli("history",{id:"T1"});
    assert.equal(history.filter(e=>e.action==="bind").length,1);
    assert.equal(history.filter(e=>e.action==="report").length,1);
    assert.deepEqual(show("T2"),original);
    assert.equal(read(file),fact);
    assert.deepEqual(steps,["ordinary","first","failed","second","read","found","report","done"]);
    const dir=t.session.file.replace(/\.jsonl$/,"");
    const children=readdirSync(dir).filter(name=>name.endsWith(".jsonl"));
    const ids=children.map(name=>{
      const entries=read(join(dir,name)).split(/\r?\n/).filter(Boolean).map(JSON.parse);
      const header=entries.find(e=>e.type==="session");
      assert.equal(realpathSync.native(header.cwd),realpathSync.native(workspace));
      return header.id;
    });
    assert.equal(ids.length,2);
    assert.ok(ids.every(Boolean));
    assert.equal(new Set([sid,...ids]).size,3);
    console.log("PASS",steps.join(" -> "));
    console.log("PASS two distinct temporary sessions, one persistent Worker assignment and report, other ticket untouched");
  } finally {
    for(const {tty,exit} of terminals) if(tty.pid()) {
      tty.write("/quit\r");
      await Promise.race([exit,Bun.sleep(2000)]);
      if(tty.pid()) tty.kill();
    }
    await Promise.allSettled(terminals.map(t=>t.exit));
    model.stop(true);
  }
}
