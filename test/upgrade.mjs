// Windows upgrade rehearsal: historical M1 and the working tree share one isolated OSA/OMP profile.
import assert from "node:assert/strict";
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {stripVTControlCharacters} from "node:util";

const repo=resolve(import.meta.dir,".."),pkg=join(repo,".runtime/node_modules/@oh-my-pi");
const bun=process.execPath;
const read=file=>readFileSync(file,"utf8");
if(process.argv[2]!=="--host") {
  const parent=realpathSync.native(tmpdir()),home=mkdtempSync(join(parent,"osa-upgrade-"));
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
    assert.ok(dirname(home)===parent && basename(home).startsWith("osa-upgrade-"));
    rmSync(home,{recursive:true,force:true,maxRetries:30,retryDelay:125});
  }
} else {
  await exercise();
}

async function exercise() {
  const home=realpathSync.native(process.cwd()),profile=process.env.PI_CODING_AGENT_DIR;
  assert.ok(home===process.env.HOME && basename(home).startsWith("osa-upgrade-") && profile===join(home,"profile"));
  const {PtySession}=await import(pathToFileURL(join(pkg,"pi-natives/native/index.js")).href);

  const m1="bdedc792e99aef982ed9e2fc6cb5eb731deb0cff";
  const oldDir=join(home,"m1"),root=join(home,"legacy project");
  mkdirSync(oldDir);
  mkdirSync(root);
  let osa=join(oldDir,"bin/osa.mjs");
  function command(args,{input,cwd=home,deny=false}={}) {
    const result=Bun.spawnSync(args,{cwd,stdin:input ? Buffer.from(JSON.stringify(input)) : "ignore",timeout:20000});
    assert.equal(result.exitCode,deny ? 1 : 0,String(result.stderr));
    return String(deny ? result.stderr : result.stdout).trim();
  }

  const archive=join(home,"m1.tar");
  command(["git","archive","--format=tar","-o",archive,m1],{cwd:repo});
  command(["tar.exe","-xf",archive],{cwd:oldDir});
  const version=JSON.parse(read(join(repo,"package.json"))).version;
  console.log("Upgrade",m1.slice(0,7),"-> working tree",version,"Bun",Bun.version);
  const cli=(op,input,deny=false)=>JSON.parse(command([bun,osa,op,"-"],{input,deny}));
  const id="T1",show=()=>cli("show",{id});
  const calls=[];
  const model=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req) {
    if(!req.url.endsWith("/chat/completions")) return new Response(null,{status:404});
    const {messages}=await req.json();
    calls.push(messages);
    const reply=calls.length===1 ? "LEGACY_SEED_SAVED" : "UPGRADE_CONTINUED";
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
      models:[{id:"local",name:"Upgrade",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
    }}}));

    const git=(...args)=>command(["git",...args],{cwd:root});
    git("init","-b","main");
    const file=join(root,"notes.txt");
    writeFileSync(file,"baseline");
    git("add","--","notes.txt");
    git("-c","user.name=OSA Test","-c","user.email=test@example.invalid","commit","-m","Fixture");
    const base=git("rev-parse","HEAD");
    writeFileSync(file,"existing uncommitted work");
    const dirty=git("status","--porcelain");
    assert.match(dirty,/notes.txt/);
    const goal="检查未完成的布局",mandate="只读，不修改、不发布";
    cli("project",{name:"legacy",root});
    cli("create",{project:"legacy",goal,mandate});
    const original=open();
    await original.wait("M1 online",()=>show().presence==="online");
    await Bun.sleep(550);
    original.send("Remember LEGACY_LAYOUT.");
    await original.wait("LEGACY_SEED_SAVED");
    const session=show().session;
    await original.wait("M1 persisted",()=>existsSync(session.file) && read(session.file).includes("LEGACY_SEED_SAVED"));
    await original.close();
    const old=show(),history=cli("history",{id});
    assert.equal(old.phase,"working");
    assert.equal(old.presence,"offline");
    assert.equal(old.writable,false);
    assert.ok(!old.workspace && !old.policy);
    assert.equal(old.assignments.length,1);
    assert.deepEqual(history.map(r=>r.action),["create","reserve","bind","exit"]);
    assert.equal(calls.length,1);
    console.log("PASS M1 T1 left open with persisted conversation, one assignment and four history events");

    // No migrations by the driver. Only change which product binary opens the same state.
    osa=join(repo,"bin/osa.mjs");
    const unchanged=()=>{
      const current=show();
      for(const field of ["id","project","goal","mandate","dir","dirIdentity","session","writable","created"])
        assert.deepEqual(current[field],old[field],field);
      assert.deepEqual(current.assignments[0],old.assignments[0]);
      assert.deepEqual(cli("history",{id}).slice(0,history.length),history);
      assert.equal(git("rev-parse","HEAD"),base);
      assert.equal(git("status","--porcelain"),dirty);
      assert.equal(read(file),"existing uncommitted work");
      assert.equal(cli("list",{}).length,1);
      return current;
    };
    unchanged();
    cli("prepare",{id});
    const prepared=unchanged();
    assert.equal(prepared.workspace.mode,"existing");
    assert.equal(prepared.workspace.base,base);
    assert.equal(prepared.workspace.initialDirty,true);
    assert.equal(prepared.workspace.dir,old.dir);
    assert.equal(unchanged().rev,prepared.rev);
    cli("prepare",{id});
    assert.equal(unchanged().rev,prepared.rev);
    const policy=cli("policy.show",{id});
    assert.equal(policy.values.reply,"local");
    assert.equal(show().writable,false);
    console.log("PASS legacy ticket readable under M4 policy defaults, no new write or reply authority");
    console.log("PASS original goal, mandate, existing dirty directory, session and event prefix preserved");
    const lease=JSON.parse(command([bun,process.env.OSA_OMP_CLI,"session","lease","--json","--",session.id]));
    assert.equal(lease.held.length,0);
    if(lease.unknown.includes(session.id)) {
      const refusal=command([bun,osa,"worker",id],{deny:true});
      assert.match(refusal,/未知|占用|lease/);
      assert.equal(unchanged().assignments.length,1);
      console.log("PASS unknown lease refused; SKIP live continuation in this restricted environment");
      return;
    }
    const resumed=open();
    await resumed.wait("same session online",()=>show().presence==="online" && show().session.id===session.id);
    await resumed.wait("LEGACY_SEED_SAVED");
    await Bun.sleep(450);
    resumed.send("Continue UPGRADE_LAYOUT.");
    await resumed.wait("UPGRADE_CONTINUED");
    await resumed.close();
    const done=unchanged();
    assert.equal(done.presence,"offline");
    assert.equal(done.assignments.length,2);
    assert.notEqual(done.assignments[1].id,old.assignments[0].id);
    assert.equal(done.assignments[1].session.id,session.id);
    assert.equal(calls.length,2);
    assert.ok(calls[1].some(m=>m.role==="user" && JSON.stringify(m.content).includes("LEGACY_LAYOUT")));
    assert.ok(calls[1].some(m=>m.role==="assistant" && JSON.stringify(m.content).includes("LEGACY_SEED_SAVED")));
    assert.ok(JSON.stringify(calls[1].at(-1).content).includes("UPGRADE_LAYOUT"));
    const journal=read(session.file).split(/\r?\n/).filter(Boolean).map(JSON.parse);
    assert.deepEqual(journal.filter(e=>e.type==="session").map(e=>e.id),[session.id]);
    for(const marker of ["LEGACY_SEED_SAVED","UPGRADE_CONTINUED"])
      assert.ok(journal.some(e=>e.message?.role==="assistant" && JSON.stringify(e.message.content).includes(marker)));
    console.log("PASS original Session ID and both turns on disk, model received M1 context; two assignments, two model calls");
  } finally {
    for(const {tty} of terminals) if(tty.pid()) tty.kill();
    await Promise.allSettled(terminals.map(t=>t.exit));
    model.stop(true);
  }
}
