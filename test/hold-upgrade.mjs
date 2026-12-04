// Upgrade a real 0.4.1 ledger using only public CLI commands. No model or network.
import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";

const repo=resolve(import.meta.dir,"..");
const old="cf5b5cc72324db3608d3d69d088a74d461bf23f9";
const parent=realpathSync.native(tmpdir()),home=mkdtempSync(join(parent,"osa-hold-upgrade-"));
const previous=join(home,"old"),project=join(home,"work"),archive=join(home,"old.tar");
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
  /^(path|pathext|systemroot|systemdrive|windir|comspec)$/i.test(k)));
Object.assign(env,{
  HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,TEMP:home,TMP:home,
  OSA_HOME:join(home,"state"),PI_CODING_AGENT_DIR:join(home,"profile"),
  GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:join(home,"no-global-gitconfig"),
});
function command(args,cwd=home,input,deny=false) {
  const r=Bun.spawnSync(args,{cwd,env,windowsHide:true,timeout:30000,
    stdin:input===undefined?"ignore":Buffer.from(JSON.stringify(input))});
  assert.equal(r.exitCode,deny?1:0,args.join(" ")+" "+String(r.stderr));
  return String(deny?r.stderr:r.stdout).trim();
}
let base=previous;
const call=(op,p,deny=false)=>JSON.parse(command(
  [process.execPath,join(base,"bin/osa.mjs"),op,"-"],home,p,deny));
const create=goal=>call("create",{project:"fixture",goal}).id;
const show=id=>call("show",{id});
const paused=id=>call("pause",{id});

try {
  mkdirSync(previous);mkdirSync(project);
  command(["git","archive","--format=tar","-o",archive,old],repo);
  command([process.platform==="win32"?"tar.exe":"tar","-xf",archive],previous);
  assert.equal(JSON.parse(readFileSync(join(previous,"package.json"),"utf8")).version,"0.4.1");
  call("project",{name:"fixture",root:project});
  const simple=create("explicit pause");
  paused(simple);
  const overwritten=create("pause while waiting, reason later replaced");
  call("run",{id:overwritten});
  const question=call("ask",{id:overwritten,text:"选择哪个布局？"}).question.id;
  const originalReason=paused(overwritten).reason;
  assert.notEqual(call("restrict",{id:overwritten}).reason,originalReason);
  const released=create("pause followed by manual run");
  paused(released);
  const queued=call("run",{id:released}).pending[0].action;
  const other=create("restriction only");
  assert.equal(call("restrict",{id:other}).phase,"paused");
  const waiting=create("pause followed by run restoring a question");
  call("run",{id:waiting});
  call("ask",{id:waiting,text:"仍需确认"});
  paused(waiting);
  const waitingId=call("run",{id:waiting}).question.id;
  const rework=create("explicit pause followed by completed manual report, then rework");
  paused(rework);
  call("report",{id:rework,summary:"人工交付",checks:"核对记录"});
  assert.equal(call("feedback",{id:rework,text:"补充说明"}).phase,"paused");
  const ids=[simple,overwritten,released,other,waiting,rework];
  for(const id of ids) assert.equal(show(id).hold,undefined);
  console.log("Prepared",old.slice(0,7),"0.4.1 through the original CLI, six distinct histories");

  base=repo;
  const list=()=>new Map(call("list",{}).map(t=>[t.id,t]));
  const first=list();
  for(const id of [simple,overwritten]) {
    const h=first.get(id).hold;
    assert.ok(h?.id,"list missed legacy hold "+id);
    const t=show(id);
    assert.equal(t.hold.id,h.id);
    assert.equal(show(id).rev,t.rev,"repeated reads changed ticket revision");
    assert.equal(list().get(id).hold.id,h.id,"another CLI process lost or rotated the hold");
    assert.equal(t.pending.length,0);
    call("run",{id},true);
    call("resume",{id,hold:"wrong"},true);
    assert.equal(show(id).hold.id,h.id);
  }
  assert.equal(show(overwritten).question.id,question);
  call("answer",{id:overwritten,question,text:"A"},true);
  call("report",{id:simple,summary:"不能绕过等待",checks:"未执行"},true);
  console.log("PASS list/show agree after restart, original and overwritten pauses survive; no run, answer or manual delivery");

  for(const id of [released,other,waiting,rework]) assert.ok(!show(id).hold,"spurious hold "+id);
  assert.deepEqual(show(released).pending.map(x=>x.action),[queued]);
  assert.equal(show(waiting).question.id,waitingId);
  assert.equal(show(waiting).phase,"waiting");
  console.log("PASS prior run, restored question, restriction-only pause and later rework get no false hold");

  const resume=id=>call("resume",{id,hold:first.get(id).hold.id});
  assert.equal(resume(simple).pending.length,1);
  call("resume",{id:simple,hold:first.get(simple).hold.id},true);
  assert.equal(show(simple).pending.length,1);
  const t=resume(overwritten);
  assert.ok(!t.hold && !t.writable);
  assert.equal(t.phase,"waiting");
  assert.notEqual(t.question.id,question);
  assert.equal(t.pending.length,0);
  for(const id of [simple,overwritten]) assert.ok(!show(id).hold,"legacy hold resurrected");
  console.log("PASS matching local resume works once; old write grant stays withdrawn and unresolved question gets a fresh ID");
} finally {
  assert.ok(dirname(home)===parent && basename(home).startsWith("osa-hold-upgrade-"));
  rmSync(home,{recursive:true,force:true,maxRetries:10,retryDelay:150});
}
