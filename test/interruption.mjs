// Product P5: interrupt the process tree after a real controlled write and before the final report.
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
  const parent=realpathSync.native(tmpdir()),home=mkdtempSync(join(parent,"osa-interruption-"));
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
    assert.ok(dirname(home)===parent && basename(home).startsWith("osa-interruption-"));
    for(let i=0;;i++) {
      try {rmSync(home,{recursive:true,force:true});break;}
      catch(error) {if(i>=60) throw error;await Bun.sleep(250);}
    }
  }
} else {
  await exercise();
}

async function exercise() {
  const home=realpathSync.native(process.cwd()),profile=process.env.PI_CODING_AGENT_DIR;
  assert.ok(home===process.env.HOME && basename(home).startsWith("osa-interruption-") && profile===join(home,"profile"));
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
  const id="T1",show=(id="T1")=>cli("show",{id});
  const calls=[];
  let hints=0;
  const payload="original bytes after the approved write\n";
  const model=Bun.serve({hostname:"127.0.0.1",port:0,idleTimeout:90,async fetch(req) {
    if(!req.url.endsWith("/chat/completions")) return new Response(null,{status:404});
    const {messages}=await req.json(),last=messages.at(-1);
    if(last.role==="tool") {
      calls.push("write-result");
      return new Promise(done=>req.signal.addEventListener("abort",()=>done(new Response())));
    }
    const input=JSON.stringify(last.content);
    const work=input.includes("OSA_WORK");
    const hint=!work && input.includes("Compress into one routing hint") && input.includes("Skill: osa");
    if(hint) hints++;
    else calls.push(work?"execute":input.includes("Remember this session")?"seed":"unexpected");
    const delta=work ? {tool_calls:[{index:0,id:"first",type:"function",function:{
      name:"osa_work",arguments:JSON.stringify({action:"write",text:JSON.stringify({path:"result.txt",content:payload})}),
    }}]} : {content:hint?"Coordinate persistent OMP tickets":"P5_SEED"};
    const part=(delta,finish_reason=null)=>"data: "+JSON.stringify({
      id:"fixture",object:"chat.completion.chunk",created:1,model:"local",
      choices:[{index:0,delta,finish_reason}],
    })+"\n\n";
    return new Response(part({role:"assistant"})+part(delta,work?"tool_calls":"stop")+"data: [DONE]\n\n",
      {headers:{"Content-Type":"text/event-stream"}});
  }});
  const terms=[];
  const dead=pid=>{
    try {process.kill(pid,0);return false;}
    catch(e) {if(e.code==="ESRCH") return true; throw e;}
  };
  async function wait(label,test,diagnostic=()=>"") {
    const until=Date.now()+30000;
    while(!test()) {
      if(Date.now()>until) throw Error(label+" "+diagnostic());
      await Bun.sleep(200);
    }
  }
  function open(id) {
    const tty=new PtySession();
    let tail="",ended;
    const exit=tty.startArgv({application:bun,cwd:home,cols:140,rows:40,timeoutMs:120000,args:[osa,"worker",id]},
      (error,s)=>{tail=(tail+(error||s)).slice(-12000);}).then(r=>ended=r);
    terms.push({tty,exit});
    return {
      send:s=>tty.write(s+"\r"),
      wait:(label,test)=>wait(label,()=>!ended&&test(stripVTControlCharacters(tail)),()=>stripVTControlCharacters(tail).slice(-800)),
      async close() {
        tty.write("/quit\r");
        const result=await exit;
        assert.equal(result.exitCode,0);
        assert.ok(!result.cancelled&&!result.timedOut);
      },
      async crash() {
        tty.kill();
        const result=await exit;
        assert.ok(!result.timedOut&&(result.cancelled||result.exitCode!==0));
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
      models:[{id:"local",name:"P5",reasoning:false,input:["text"],contextWindow:64000,maxTokens:2048}],
    }}}));
    for(const name of ["interrupt","revoked"]) {
      const root=join(home,name);
      mkdirSync(root);
      cli("project",{name,root});
      const ticket=cli("create",{project:name,mode:"existing",goal:"Write result.txt only"});
      cli("grant",{id:ticket.id,path:"result.txt"});
    }

    const b="T2";
    const queued=cli("run",{id:b});
    assert.equal(queued.pending[0].state,"queued");
    cli("restrict",{id:b});
    const revoked=open(b);
    await revoked.wait("restricted worker attached",()=>show(b).presence==="online");
    await Bun.sleep(1400);
    assert.equal(show(b).pending.length,0);
    assert.equal(show(b).writable,false);
    assert.ok(!existsSync(join(show(b).dir,"result.txt")));
    assert.deepEqual(calls,[]);
    await revoked.close();
    console.log("PASS offline queued work withdrawn before launch, no work turn or write; OMP skill hints:",hints);

    const first=open(id);
    await first.wait("first worker ready",s=>s.includes("Worker")&&show().presence==="online");
    first.send("Remember this session");
    await first.wait("durable first reply",s=>s.includes("P5_SEED")&&existsSync(show().session.file));
    cli("run",{id});
    await first.wait("controlled write complete",()=>calls.includes("write-result"));
    const before=show(), {pid,launcher}=before.owner;
    const file=join(before.dir,"result.txt");
    assert.equal(read(file),payload);
    assert.equal(before.delivery,null);
    assert.equal(before.pending.length,1);
    assert.equal(before.pending[0].state,"running");
    const action=before.pending[0].action;
    const writes=()=>cli("history",{id}).filter(row=>row.action==="write");
    assert.equal(writes().length,1);
    await first.crash();
    await wait("both synthetic processes exited",()=>dead(pid)&&dead(launcher));
    const lost=show();
    assert.equal(lost.presence,"unknown");
    assert.match(command([bun,osa,"worker",id],{deny:true}),/占用|失联/);
    const {createHash}=await import("node:crypto");
    const digest=()=>createHash("sha256").update(readFileSync(file)).digest("hex");
    assert.equal(writes()[0].detail.after,digest());
    console.log("PASS Worker terminated after one verified write, orphan claim blocks second launch");
    const lease=()=>JSON.parse(command([bun,process.env.OSA_OMP_CLI,"session","lease","--json","--",before.session.id]));
    const release={id,rev:lost.rev,evidence:"Both known fixture processes exited. No delegated writers. File SHA256 "+digest()};
    if(lease().unknown.includes(before.session.id)) {
      assert.match(cli("release",release,true).error,/未知|占用|核对/);
      assert.ok(show().owner);
      console.log("LIMIT unknown lease blocks release as required; rerun under normal Windows permissions for recovery");
      return;
    }
    assert.deepEqual(lease().held,[]);
    const released=cli("release",release);
    assert.equal(released.phase,"check");
    assert.equal(released.owner,null);
    const pending=open(id);
    await pending.wait("reopened before reconciliation",s=>s.includes("P5_SEED")&&show().presence==="online");
    await Bun.sleep(1500);
    assert.equal(show().phase,"check");
    assert.equal(show().session.id,before.session.id);
    await pending.close();
    assert.deepEqual(calls,["seed","execute","write-result"]);
    assert.equal(writes().length,1);
    console.log("PASS reopening the unresolved turn preserves check without replay");
    const inspect=cli("inspect",{id});
    assert.equal(inspect.actions.length,1);
    assert.equal(inspect.actions[0].state,"check");
    assert.equal(inspect.actions[0].action,action);
    const report={id,summary:"Recovered original file",checks:"Compared actual SHA256 to successful write history",files:["result.txt"]};
    assert.match(cli("report",report,true).error,/核对|动作/);
    const reconcile={id,rev:inspect.rev,action,result:"done",evidence:"Only intended change confirmed by SHA256 "+digest()};
    assert.match(cli("reconcile",{...reconcile,rev:inspect.rev-1},true).error,/版本/);
    const checked=cli("reconcile",reconcile);
    assert.equal(checked.phase,"paused");
    assert.equal(checked.pending.length,0);
    assert.ok(cli("reconcile",{...reconcile,rev:checked.rev},true).error);
    console.log("PASS release marks unfinished turn for inspection, stale and duplicate confirmations refused");

    const resumed=open(id);
    await resumed.wait("original session reopened",s=>s.includes("P5_SEED")&&show().presence==="online");
    assert.equal(show().session.id,before.session.id);
    await Bun.sleep(1500);
    await resumed.close();
    assert.deepEqual(calls,["seed","execute","write-result"]);
    assert.equal(writes().length,1);
    assert.equal(digest(),writes()[0].detail.after);
    const reviewed=cli("report",report);
    assert.equal(reviewed.phase,"review");
    assert.equal(cli("accept",{id,version:reviewed.delivery.version}).phase,"accepted");
    console.log("PASS original session reopened, no replay, one write total, manual report and acceptance");
  } finally {
    for(const {tty} of terms) if(tty.pid()) tty.kill();
    await Promise.allSettled(terms.map(t=>t.exit));
    model.stop(true);
  }
}
