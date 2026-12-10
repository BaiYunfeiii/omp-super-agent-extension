import {spawn} from "node:child_process";
import {createHmac,randomBytes,randomUUID} from "node:crypto";
import {connect} from "node:net";
import {resolve,join} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath} from "node:url";
import {requireThat as must} from "./common.mjs";
import {ownerPresence} from "./store.mjs";
import {routerSession,routerOwner,lastRouterRun} from "./routers.mjs";
import {touchRouter} from "./router-queue.mjs";

const host=fileURLToPath(new URL("./pty-host.mjs",import.meta.url));
const lost="托管终端身份或占用无法确认，请核对原进程。未重启";
const row=(store,id)=>id.startsWith("R") ? routerOwner(store,id) : store.db.query(
  "SELECT terminals.*,launcher,pid,sid,state,seen FROM terminals JOIN owners USING(id,token) WHERE id=?"
).get(id);
export const hasTerminal=(store,id)=>!!row(store,id);

export async function ensureTerminal(store,id,entry,signal,{first=false,previous,autoAction}={}) {
  const router=id.startsWith("R");
  const ticket=router ? null : store.run("show",{id});
  if(!router) must((ticket.session || first || ticket.hosted) && !ticket.handoff,"需要已绑定的原会话");
  const sid=router ? routerSession(store,id).sid : ticket.session?.id;
  const generation=router ? lastRouterRun(store,id)?.runId : ticket.assignments.at(-1)?.id;
  if(previous!==undefined) must((previous??"")===(generation??""),"运行实例已变化，请刷新");
  const presence=router ? ownerPresence(routerOwner(store,id)) : ticket.presence;
  let child, failure;
  if(presence==="offline") {
    must(entry && (router || !sid || ticket.historyFilePresent),"原会话不可用");
    const name="osa-"+randomUUID();
    const pipe=process.platform==="win32" ? "\\\\.\\pipe\\"+name : join(tmpdir(),name+".sock");
    const env={...process.env,OSA_HOME:store.home,OSA_PIPE:pipe,OSA_HOST_SID:sid??"",OSA_PREVIOUS:generation??"",
      OSA_SECRET:randomBytes(32).toString("hex"),OSA_AUTO_ACTION:autoAction??"",
      OSA_AUTO_DISPATCHER:autoAction?String(process.pid):""};
    if(env.OSA_OMP_CLI) env.OSA_OMP_CLI=resolve(env.OSA_OMP_CLI);
    child=spawn("node",[host,process.execPath,entry,router?"hosted-router":"hosted-worker",id],{
      env,detached:true,windowsHide:true,stdio:"ignore",
    });
    child.once("error",()=>{failure="无法启动终端宿主，请检查 Node.js 和 node-pty";});
    child.unref();
  } else {
    if(autoAction) return {busy:true};
    must(presence!=="unknown",lost);
    must(hasTerminal(store,id),ticket?.mode==="rpc"
      ?"旧版后台 RPC 正在运行，请等待它释放原会话后再打开终端"
      :"独立本机窗口正在使用原会话，请回到该窗口或等它退出");
  }
  // Concurrent opens may start two launchers. Only the SQLite reservation winner
  // can start OMP. Both clients discover that same generation.
  const deadline=Date.now()+(autoAction?60000:30000);
  while(Date.now()<deadline) {
    signal.throwIfAborted();
    const r=row(store,id);
    if(autoAction && r?.state==="online" && ownerPresence(r)==="online") return {hosted:true};
    if(r && r.state!=="starting") {
      must(ownerPresence(r)==="online" && r.sid && (!sid || r.sid===sid),lost);
      return r;
    }
    if(autoAction && !r && (child?.exitCode===75 || store.owner(id))) return {busy:true};
    if(autoAction && !r && child?.exitCode===76) return {busy:true,preparing:true};
    if(!r && (failure || child?.exitCode!=null || child?.signalCode))
      throw Error(failure || "终端启动失败，请核对原会话、目录占用和本机 OMP 环境");
    await Bun.sleep(100);
  }
  throw Error("等待终端绑定超时，请刷新工单核对占用");
}

export function startAutomaticWorker(store,ticket,entry) {
  const action=ticket.pending.find(job=>job.state==="queued")?.action;
  must(action,"没有可领取的派工");
  return ensureTerminal(store,ticket.id,entry,new AbortController().signal,{
    first:true,previous:ticket.assignments.at(-1)?.id??"",autoAction:action,
  });
}

export async function linkTerminal({store,id,entry,signal,receive,closed}) {
  const r=await ensureTerminal(store,id,entry,signal);
  signal.throwIfAborted();
  const socket=connect(r.pipe);
  const nonce=randomBytes(32).toString("hex");
  const proof=role=>createHmac("sha256",r.secret).update(role+":"+nonce).digest("hex");
  let ready=false, buffer="", failure;
  const stop=()=>socket.destroy();
  const fail=()=>{failure=lost;stop();};
  const timer=setTimeout(fail,10000);
  const valid=()=>{
    const current=row(store,id);
    return current?.token===r.token && current.pipe===r.pipe && current.secret===r.secret &&
      ownerPresence(current)==="online" && current.pid===r.pid &&
      current.sid===r.sid && current.launcher===r.launcher &&
      (id.startsWith("R") ? routerSession(store,id).sid : store.get(id).session?.id)===r.sid;
  };
  const watch=setInterval(()=>{try {
    if(!valid()) fail();
    else if(ready && r.runId) touchRouter(store,r.runId);
  } catch {fail();}},2000);
  signal.addEventListener("abort",stop,{once:true});
  socket.once("close",()=>{
    clearTimeout(timer);
    clearInterval(watch);
    signal.removeEventListener("abort",stop);
    closed(failure || (!ready ? lost : undefined));
  });
  socket.on("error",fail);
  const send=frame=>socket.write(JSON.stringify(frame)+"\n");
  socket.once("connect",()=>send({type:"hello",nonce,proof:proof("client")}));
  socket.setEncoding("utf8");
  socket.on("data",chunk=>{
    try {
      buffer+=chunk;
      let end;
      while((end=buffer.indexOf("\n"))>=0) {
        const frame=JSON.parse(buffer.slice(0,end));
        buffer=buffer.slice(end+1);
        if(!ready) {
          must(frame.type==="snapshot" && frame.proof===proof("host") && frame.pid===r.launcher && valid(),lost);
          clearTimeout(timer);
          if(r.runId) touchRouter(store,r.runId);
          ready=true;
          delete frame.proof;
        }
        receive(frame);
      }
      must(buffer.length<8*1024*1024,lost);
    } catch {fail();}
  });
  return frame=>{
    if(!ready || socket.destroyed) return;
    try {if(!valid() || socket.writableLength>512*1024) return fail();}
    catch {return fail();}
    if(frame?.type==="input" && typeof frame.data==="string" && frame.data.length<=65536)
      send({type:"input",data:frame.data});
    else if(frame?.type==="resize" && Number.isInteger(frame.cols) && Number.isInteger(frame.rows))
      send({type:"resize",cols:frame.cols,rows:frame.rows});
    else if(["claim","release"].includes(frame?.type)) send({type:frame.type});
  };
}

export async function attachConsole(store,id,entry) {
  const {stdin,stdout}=process;
  must(stdin.isTTY && stdout.isTTY,"接入托管终端需要交互式终端");
  const controller=new AbortController();
  let writer=false, send, finish;
  const done=new Promise(resolve=>{finish=resolve;});
  const resize=()=>{if(writer) send?.({type:"resize",cols:stdout.columns,rows:stdout.rows});};
  const input=data=>{
    for(const part of data.split(/([\x1d\x07])/)) {
      if(part==="\x1d") return finish();
      if(part==="\x07") send?.({type:writer?"release":"claim"});
      else if(writer && part) send?.({type:"input",data:part});
    }
  };
  const raw=stdin.isRaw;
  try {
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.on("data",input).once("end",finish).resume();
    stdout.on("resize",resize);
    send=await linkTerminal({store,id,entry,signal:controller.signal,closed:finish,receive(frame){
      if(["snapshot","control"].includes(frame.type)) {
        writer=frame.writer;
        resize();
        process.stderr.write("\r\n[OSA "+(writer?"可输入":"只读")+" · Ctrl+G 切换输入权 · Ctrl+] 断开]\r\n");
      }
      if(["snapshot","output"].includes(frame.type)) stdout.write(frame.data);
      if(frame.type==="exit") finish();
    }});
    const error=await done;
    if(error) throw Error(error);
  } finally {
    controller.abort();
    stdout.off("resize",resize);
    stdin.off("data",input).off("end",finish).pause();
    stdin.setRawMode(raw);
    stdout.write("\x1b[?1049l\x1b[?25h\x1b[0m\r\n");
  }
}
