import {spawn} from "node:child_process";
import {randomUUID} from "node:crypto";
import {verifyCommand} from "./access.mjs";
import {now,requireThat as must,text} from "./common.mjs";
import {interrupt,pending} from "./workflow.mjs";
import {verifyWorkspace} from "./workspace.mjs";

const outputLimit=32*1024;
const inheritedEnvironment=/^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TMP|TEMP|LANG|LC_ALL)$/i;

function authorize(api,id,name,actor,signal) {
  must(actor?.kind==="worker","只有已绑定 Worker 可运行项目验证命令");
  must(!signal?.aborted,"验证命令已取消");
  const ticket=api.get(id);
  api.verify(ticket,actor);
  must(ticket.phase==="working" && !ticket.hold && !ticket.block && !ticket.question &&
    !ticket.handoff && !ticket.delivery,"当前工单不能运行验证命令");
  must(ticket.workspace?.dir===ticket.dir,"请先准备工单工作目录");
  const policy=api.effective(ticket);
  must(policy.writable && (policy.autonomy!=="plan" || ticket.planApproved),"当前策略或方案审批不允许执行验证命令");
  const commands=api.access(ticket).commands ?? {};
  must(Object.hasOwn(commands,name),"当前工单未授权该验证命令");
  return {ticket,recipe:commands[name]};
}

function observeProcess(child,check,signal) {
  let stop,resolved=false,truncated=false,size=0,problem,grace;
  const chunks=[];
  const result=new Promise((resolve,reject)=>{
    const collect=chunk=>{
      const remaining=outputLimit-size;
      if(remaining>0) {
        const keep=chunk.subarray(0,remaining);
        chunks.push(keep);size+=keep.length;
      }
      if(chunk.length>remaining) truncated=true;
    };
    child.stdout.on("data",collect);
    child.stderr.on("data",collect);
    const cancel=()=>stop(Error("验证命令已取消"));
    const deadline=setTimeout(()=>stop(Error("验证命令超时")),60_000);
    const interval=setInterval(()=>{
      try {check();} catch(error) {stop(error);}
    },100);
    function finish(error,exitCode) {
      if(resolved) return;
      resolved=true;
      clearTimeout(deadline);clearTimeout(grace);clearInterval(interval);
      signal?.removeEventListener("abort",cancel);
      if(error) reject(error);
      else resolve({exitCode,output:Buffer.concat(chunks).toString("utf8"),truncated});
    }
    stop=error=>{
      if(problem || resolved) return;
      problem=error;
      if(child.pid && child.exitCode===null && child.signalCode===null) {
        try {child.kill("SIGKILL");} catch { /* The attempt remains uncertain. */ }
      }
      // A descendant may retain the pipes after the direct child exits.
      grace=setTimeout(()=>{
        child.stdout.destroy();child.stderr.destroy();child.unref();
        finish(problem);
      },1000);
    };
    signal?.addEventListener("abort",cancel,{once:true});
    if(signal?.aborted) cancel();
    child.once("error",error=>{
      if(child.pid) stop(error);
      else finish(error);
    });
    child.once("close",code=>finish(problem ?? (code===null ? Error("验证命令异常退出") : undefined),code));
  });
  return {result,stop};
}

export async function runValidationCommand(api,p,actor,signal) {
  must(p && Object.keys(p).every(key=>["id","name"].includes(key)),"只能选择已授权的验证命令名称");
  const id=text(p.id,"工单号",80),name=text(p.name,"验证命令名称",80);
  const {db,get,owner,save,log}=api;
  const action=randomUUID();
  const initial=db.transaction(()=>{
    const {ticket,recipe}=authorize(api,id,name,actor,signal);
    const [turn,...other]=pending(db,id);
    must(turn?.state==="running" && turn.owner===actor.token && turn.revision===ticket.revision &&
      turn.detail.reason && !other.length,
      "只有正在执行且没有其他待处理动作的回合可运行验证命令");
    db.query("INSERT INTO actions VALUES (?,?,?,'running',?,?,?)")
      .run(action,id,ticket.revision,actor.token,JSON.stringify({command:name}),now());
    return {revision:ticket.revision,turn:turn.action,recipe:JSON.stringify(recipe)};
  }).immediate();

  function check() {
    const {ticket,recipe}=authorize(api,id,name,actor,signal);
    must(ticket.revision===initial.revision && JSON.stringify(recipe)===initial.recipe,
      "验证命令授权已变化");
    const active=db.query("SELECT COUNT(*) AS count FROM actions WHERE id=? AND owner=? AND state='running' AND action IN (?,?)")
      .get(id,actor.token,initial.turn,action).count;
    must(active===2,"当前回合或验证命令已失效");
    return {ticket,recipe};
  }

  let processHandle,observed;
  try {
    // Journal before spawning. The shared write lock serializes the final check
    // and spawn against an operator revoking permission from another process.
    db.transaction(()=>{
      const {ticket,recipe}=check();
      verifyWorkspace(ticket.workspace);
      const executable=verifyCommand(recipe);
      const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>inheritedEnvironment.test(key)));
      processHandle=spawn(executable,recipe.args,{cwd:ticket.dir,env,shell:false,windowsHide:true,stdio:["ignore","pipe","pipe"]});
      observed=observeProcess(processHandle,check,signal);
      if(processHandle.pid) db.query("UPDATE actions SET detail=? WHERE action=?")
        .run(JSON.stringify({command:name,pid:processHandle.pid}),action);
    }).immediate();
    const result=await observed.result;
    db.transaction(()=>{
      const {ticket}=check();
      verifyWorkspace(ticket.workspace);
      db.query("UPDATE actions SET state='done' WHERE action=?").run(action);
      log(id,"command",{action,name,exitCode:result.exitCode,truncated:result.truncated});
    }).immediate();
    return {action,name,...result};
  } catch(error) {
    if(observed) {
      observed.stop(error);
      try {await observed.result;} catch { /* The journal records uncertain effects below. */ }
    }
    db.transaction(()=>{
      const ticket=get(id);
      if(!processHandle?.pid) {
        db.query("UPDATE actions SET state='cancelled' WHERE action=? AND state='running'").run(action);
        log(id,"command-not-started",{action,name});
        return;
      }
      // Another guard may already have fenced this command and preserved
      // newer feedback. Do not interrupt the ticket twice.
      const changed=db.query("UPDATE actions SET state='check' WHERE action=? AND state='running'").run(action);
      if(changed.changes && owner(id)?.token===actor.token) {
        interrupt(db,ticket,"验证命令结果需核对："+error.message);
        save(ticket,"uncertain",{action,command:name});
      }
    }).immediate();
    throw error;
  }
}
