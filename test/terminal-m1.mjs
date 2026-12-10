// Windows acceptance run against a freshly unpacked product, never the source extension.
import assert from "node:assert/strict";
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename, dirname, join, resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {stripVTControlCharacters} from "node:util";

const repo = resolve(import.meta.dir,"..");
const modules = resolve(repo,".runtime/node_modules");
const bun = process.execPath;
if (process.argv[2] !== "--host") {
  const parent = resolve(tmpdir());
  const home = mkdtempSync(join(parent,"osa-m1-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(path|pathext|systemroot|systemdrive|windir|comspec|temp|tmp)$/i.test(k)));
  Object.assign(env,{
    HOME:home, USERPROFILE:home, APPDATA:home, LOCALAPPDATA:home, TMP:home, TEMP:home,
    OSA_HOME:join(home,"state"), OSA_OMP_CLI:join(modules,"@oh-my-pi/pi-coding-agent/dist/cli.js"),
    PI_CODING_AGENT_DIR:join(home,"profile"), OMP_DAEMON_DIR:join(home,"daemon"),
    OMP_DAEMON_IDLE_EXIT_GRACE_MS:"250", PI_NOTIFICATIONS:"off", TERM:"xterm-256color",
    HTTP_PROXY:"http://127.0.0.1:1", HTTPS_PROXY:"http://127.0.0.1:1", NO_PROXY:"127.0.0.1",
    GIT_CONFIG_NOSYSTEM:"1", GIT_CONFIG_GLOBAL:join(home,"empty"),
  });
  try {
    process.exitCode=await Bun.spawn([bun,import.meta.path,"--host"],{
      cwd:home,env,stdout:"inherit",stderr:"inherit",
    }).exited;
  } finally {
    assert.ok(dirname(home)===parent && basename(home).startsWith("osa-m1-"));
    for(let i=0;;i++) {
      try {rmSync(home,{recursive:true,force:true});break;}
      catch(error) {
        if(i>=60 || !["EPERM","EBUSY","ENOTEMPTY","EACCES"].includes(error.code)) throw error;
        await Bun.sleep(250);
      }
    }
  }
} else {
  await exercise();
}

async function exercise() {
  const home=process.cwd(), agent=process.env.PI_CODING_AGENT_DIR;
  assert.equal(process.env.HOME,home);
  const {PtySession}=await import(pathToFileURL(join(modules,"@oh-my-pi/pi-natives/native/index.js")).href);
  const osa=join(home,"package/bin/osa.mjs");
  function command(argv,input,cwd=home,fail=false) {
    const r=Bun.spawnSync(argv,{cwd,stdin:input ? Buffer.from(JSON.stringify(input)) : "ignore",timeout:20000});
    const output=String(fail ? r.stderr : r.stdout).trim();
    assert.equal(fail ? r.exitCode===1 : r.exitCode===0,true,String(r.stderr));
    return output;
  }
  const archive=join(home,"release.tgz");
  command([bun,"pm","pack","--ignore-scripts","--filename",archive],null,repo);
  command(["tar.exe","-xf",archive]);
  assert.ok(existsSync(osa));
  assert.ok(!existsSync(join(home,"package/.runtime")));
  const query=(...args)=>JSON.parse(command([bun,osa,...args]));
  const deny=(id,pattern)=>assert.match(command([bun,osa,"worker",id],null,home,true),pattern);
  const show=id=>query("show",id);
  console.log("PASS clean archive",JSON.parse(readFileSync("package/package.json","utf8")).version);

  let requests=0;
  const model=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req) {
    if (!req.url.endsWith("/chat/completions")) return new Response(null,{status:404});
    const {messages,tools}=await req.json();
    const last=messages.at(-1);
    const route=last.role==="user" && JSON.stringify(last.content).includes("ROUTE_FIXTURE") &&
      tools?.some(t=>t.function?.name==="osa_route");
    const delta=route ? {tool_calls:[{index:0,id:"route1",type:"function",function:{
      name:"osa_route",arguments:JSON.stringify({action:"create",text:JSON.stringify({project:"alpha",goal:"Independent review"})}),
    }}]} : {content:"M1_MODEL_OK"};
    requests++;
    const part=(delta,finish_reason=null)=>"data: "+JSON.stringify({
      id:"fixture",object:"chat.completion.chunk",created:1,model:"local",
      choices:[{index:0,delta,finish_reason}],
    })+"\n\n";
    return new Response(part({role:"assistant"})+part(delta)+
      part({},route?"tool_calls":"stop")+"data: [DONE]\n\n",{headers:{"Content-Type":"text/event-stream"}});
  }});
  const terminals=[];
  try {
    mkdirSync(agent);
    writeFileSync(join(agent,"config.yml"),JSON.stringify({
      startup:{setupWizard:false,checkUpdate:false},update:{auto:false},composer:{predictions:false},
      mcp:{shared:false,enableProjectConfig:false},
      spelling:{autocomplete:"off"},
      modelRoles:{default:"fixture/local"},task:{crossInstance:false},retry:{enabled:false},
    }));
    writeFileSync(join(agent,"models.yml"),JSON.stringify({providers:{fixture:{
      api:"openai-completions",baseUrl:model.url.origin+"/v1",apiKey:"local-fixture",
      models:[{id:"local",name:"M1",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
    }}}));
    const sleep=ms=>Bun.sleep(ms);
    function open(...args) {
      const tty=new PtySession();
      let output="",ended=false;
      const exit=tty.startArgv({application:bun,cwd:home,cols:144,rows:42,timeoutMs:150000,
        args:args[0]==="ordinary" ? [process.env.OSA_OMP_CLI,"--extension",join(home,"package/index.ts")] : [osa,...args]},
        (e,s)=>{output=(output+(e||s)).slice(-60000);}).then(r=>{ended=true;return r;});
      terminals.push({tty,exit});
      const plain=()=>stripVTControlCharacters(output);
      return {
        send(line) { output=""; tty.write(line+"\r"); },
        async wait(label,condition=()=>plain().includes(label)) {
          const end=Date.now()+30000;
          while(!condition()) {
            if(ended||Date.now()>end) throw Error(args+" waiting for "+label+": "+plain().slice(-1800));
            await sleep(160);
          }
        },
        async quit() {
          tty.write("/quit\r");
          const result=await exit;
          assert.equal(result.exitCode,0,JSON.stringify(result));
          assert.ok(!result.timedOut && !result.cancelled);
        },
      };
    }
    for (const name of ["alpha","beta"]) {
      const path=join(home,name+" project");
      mkdirSync(path);
      query("project",name,path);
      command([bun,osa,"create","-"],{project:name,goal:"Same goal",dir:"."});
    }
    const ordinary=open("ordinary");
    await sleep(2200);
    ordinary.send("/osa list");
    await ordinary.wait("先输入 /osa router");
    ordinary.send("/osa router");
    await ordinary.wait("Router");
    ordinary.send("/new");
    await sleep(1200);
    ordinary.send("/osa list");
    await ordinary.wait("先输入 /osa router");
    await ordinary.quit();
    console.log("PASS ordinary session requires explicit Router opt-in");
    const router=open("router","--standalone");
    await router.wait("Router");
    const a=open("worker","T1"), b=open("worker","T2");
    await a.wait("T1 online",()=>show("T1").presence==="online");
    await b.wait("T2 online",()=>show("T2").presence==="online");
    const first=show("T1"),second=show("T2");
    assert.equal(first.goal,second.goal);
    assert.notEqual(first.dir,second.dir);
    assert.notEqual(first.session.id,second.session.id);
    deny("T1",/占用|原终端/);
    console.log("PASS distinct bindings for same goal in two projects; duplicate refused");
    await router.quit();
    a.send("Hello from M1.");
    await a.wait("M1_MODEL_OK");
    await a.wait("durable file",()=>existsSync(first.session.file));
    a.send("/new");
    await a.wait("此终端绑定");
    a.send("/osa show T1");
    await a.wait(first.session.id);
    console.log("PASS ordinary session switch clears opt-in; dedicated Worker refuses switch and stays bound");
    b.send("/osa show T2");
    await b.wait(second.session.id);
    console.log("PASS both Workers answer after Router exits");
    const next=open("router","--standalone");
    await next.wait("Router");
    next.send("/osa list");
    await next.wait("alpha");
    next.send("/osa show T1");
    await next.wait(first.session.id);
    next.send("/osa show T2");
    await next.wait(second.session.id);
    next.send("/osa stop T2");
    await next.wait("stop",()=>show("T2").phase==="stopped");
    assert.equal(show("T1").phase,"working");
    await b.quit();
    deny("T2",/停止/);
    console.log("PASS fresh Router sees both original session IDs, stops only T2");
    await a.quit();
    assert.equal(show("T1").presence,"offline");
    const leases=JSON.parse(command([bun,process.env.OSA_OMP_CLI,"session","lease","--json","--",first.session.id]));
    if (leases.unknown.includes(first.session.id)) {
      deny("T1",/未知/);
      console.log("PASS unknown lease refuses takeover; successful resume remains untested here");
    } else {
      assert.ok(!leases.held.includes(first.session.id));
      const resumed=open("worker","T1");
      await resumed.wait("T1 rebound",()=>show("T1").presence==="online");
      assert.equal(show("T1").session.id,first.session.id);
      await resumed.wait("M1_MODEL_OK");
      await resumed.quit();
      console.log("PASS exact T1 session and transcript resumed");
    }
    next.send("ROUTE_FIXTURE: open an independent read-only review in alpha");
    await next.wait("M1_MODEL_OK");
    const routed=show("T3");
    assert.equal(routed.goal,"Independent review");
    assert.equal(routed.project,"alpha");
    assert.equal(routed.writable,false);
    console.log("PASS Router model tool creates a read-only ticket in the named project");
    await next.quit();
    assert.ok(requests>0);
  } finally {
    for(const {tty} of terminals) if(tty.pid()) tty.kill();
    await Promise.allSettled(terminals.map(t=>t.exit));
    model.stop(true);
  }
}
