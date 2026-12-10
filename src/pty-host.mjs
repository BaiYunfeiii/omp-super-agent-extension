// Run in a detached Node process. Only this process owns the PTY and decides
// who may write, even when clients arrive through different Gateways.
import {createServer} from "node:net";
import {createHmac,timingSafeEqual} from "node:crypto";
import {createRequire} from "node:module";

const require=createRequire(import.meta.url);
const {Terminal}=require("@xterm/headless");
const {SerializeAddon}=require("@xterm/addon-serialize");
const pty=require("node-pty");
const {OSA_PIPE:pipe,OSA_SECRET:secret}=process.env;
const [command,...args]=process.argv.slice(2);
if(!pipe || !secret || !command) throw Error("Missing PTY host configuration");
process.umask(0o077);

const screen=new Terminal({cols:100,rows:32,scrollback:300,allowProposedApi:true});
const snapshot=new SerializeAddon();
screen.loadAddon(snapshot);
const clients=new Set(), sockets=new Set();
let worker, writer=null, ended=false, backlog=0;
let retiring=null,lastDetach=0;

// xterm parses asynchronously. Serialize snapshots, resize and broadcast with
// parser completion so a joining client never misses or repeats a chunk.
let tail=Promise.resolve();
function order(fn) {
  tail=tail.then(fn).catch(error=>{
    console.error("PTY host failed",error.message);
    worker?.kill();
    finish(1);
  });
}
function send(socket,message) {
  if(socket.destroyed) return;
  if(socket.writableLength>2*1024*1024) return socket.destroy();
  socket.write(JSON.stringify(message)+"\n");
}
function broadcast(message) {
  for(const socket of clients) send(socket,message);
}
function control(next) {
  writer=next;
  for(const socket of clients) send(socket,{type:"control",writer:socket===writer});
}
function finish(code) {
  if(ended) return;
  ended=true;
  server.close();
  broadcast({type:"exit",code});
  for(const socket of sockets) {
    socket.end();
    setTimeout(()=>socket.destroy(),1000).unref();
  }
  screen.dispose();
  process.exitCode=code;
  // ConPTY's native handles can outlive its exit event. Allow the last frame
  // to drain, then release this host even if those handles remain referenced.
  setTimeout(()=>process.exit(code),1100).unref();
}
const seen=new Set();
function proof(role,nonce) {
  return createHmac("sha256",secret).update(role+":"+nonce).digest("hex");
}
function authenticate({nonce,proof:value},role="client") {
  if(typeof nonce!=="string" || !/^[a-f0-9]{64}$/.test(nonce) || seen.has(nonce) ||
     typeof value!=="string" || !/^[a-f0-9]{64}$/.test(value) ||
     !timingSafeEqual(Buffer.from(value),Buffer.from(proof(role,nonce)))) return false;
  seen.add(nonce);
  return true;
}
function receive(socket,msg) {
  if(ended || socket.destroyed) return;
  if(!clients.has(socket)) {
    // Only the PTY host knows whether an authenticated viewer is attached.
    // Serialize admission and retirement here, across all Gateways and CLIs.
    if(msg?.type==="retire" && process.env.OSA_AUTO_ACTION) {
      if(retiring || clients.size || Date.now()-lastDetach<2000 || !authenticate(msg,"retire"))
        return socket.destroy();
      retiring=socket;
      socket.setTimeout(0);
      return send(socket,{type:"idle",proof:proof("idle",msg.nonce)});
    }
    if(retiring) return socket.destroy();
    if(msg?.type!=="hello" || !authenticate(msg)) return socket.destroy();
    socket.setTimeout(0);
    clients.add(socket);
    writer??=socket;
    return send(socket,{type:"snapshot",data:snapshot.serialize(),cols:screen.cols,rows:screen.rows,
      writer:socket===writer,pid:worker.pid,proof:proof("host",msg.nonce)});
  }
  if(msg?.type==="claim") return control(writer??socket);
  if(socket!==writer) return send(socket,{type:"control",writer:false});
  if(msg?.type==="release") return control(null);
  if(msg?.type==="input" && typeof msg.data==="string") return worker.write(msg.data);
  if(msg?.type==="resize") {
    const {cols,rows}=msg;
    if(Number.isInteger(cols) && cols>=2 && cols<=500 &&
       Number.isInteger(rows) && rows>=2 && rows<=200) {
      worker.resize(cols,rows);
      screen.resize(cols,rows);
      return broadcast({type:"resize",cols,rows});
    }
  }
  socket.destroy();
}

const server=createServer(socket=>{
  sockets.add(socket);
  socket.setTimeout(5000,()=>socket.destroy());
  socket.on("error",()=>socket.destroy());
  socket.on("close",()=>{
    sockets.delete(socket);
    if(retiring===socket) retiring=null;
    if(clients.delete(socket) && !clients.size) lastDetach=Date.now();
    if(writer===socket) control(null);
  });
  let buffer="",queued=0;
  socket.setEncoding("utf8");
  socket.on("data",chunk=>{
    buffer+=chunk;
    let end;
    while((end=buffer.indexOf("\n"))>=0) {
      if(end>131072 || ++queued>4096) return socket.destroy();
      let msg;
      try {msg=JSON.parse(buffer.slice(0,end));}
      catch {return socket.destroy();}
      buffer=buffer.slice(end+1);
      order(()=>{
        queued--;
        // A disconnected or malformed client must not tear down the PTY.
        try { receive(socket,msg); }
        catch { socket.destroy(); }
      });
    }
    if(buffer.length>131072) socket.destroy();
  });
});
server.maxConnections=32;
server.listen(pipe,()=>{
  worker=pty.spawn(command,args,{name:"xterm-256color",cols:screen.cols,rows:screen.rows,
    cwd:process.cwd(),env:{...process.env,TERM:"xterm-256color",COLORTERM:"truecolor"}});
  worker.onData(data=>{
    backlog+=data.length;
    if(backlog>1024*1024) worker.pause();
    order(async()=>{
      if(ended) return;
      await new Promise(done=>screen.write(data,done));
      broadcast({type:"output",data});
      const paused=backlog>1024*1024;
      backlog-=data.length;
      if(paused && backlog<=1024*1024) worker.resume();
    });
  });
  worker.onExit(({exitCode})=>order(()=>finish(exitCode)));
  if(process.platform==="win32") {
    // ConPTY can also keep its output pipe open after the launcher is gone.
    // Only a confirmed missing process permits this fallback.
    const watch=setInterval(()=>{
      try {process.kill(worker.pid,0);}
      catch(error) {
        if(error.code!=="ESRCH") return;
        clearInterval(watch);
        setTimeout(()=>order(()=>finish(1)),1500).unref();
      }
    },500);
    watch.unref();
  }
});
