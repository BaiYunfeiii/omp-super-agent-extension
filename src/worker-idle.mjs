import {createHmac,randomBytes} from "node:crypto";
import {connect} from "node:net";

// The socket is a short-lived reservation against new attachments. Keep it
// open through shutdown only if the Worker also wins the SQLite idle check.
export function requestIdleExit(store,id,actor,commit) {
  const host=store.db.query("SELECT pipe,secret FROM terminals WHERE id=? AND token=?").get(id,actor.token);
  if(!host) return;
  const nonce=randomBytes(32).toString("hex");
  const proof=role=>createHmac("sha256",host.secret).update(role+":"+nonce).digest("hex");
  return new Promise((resolve,reject)=>{
    const socket=connect(host.pipe);
    let buffer="",accepted=false;
    socket.setEncoding("utf8");
    socket.setTimeout(2000,()=>socket.destroy());
    socket.on("error",()=>socket.destroy());
    socket.once("close",()=>resolve(false));
    socket.once("connect",()=>socket.write(JSON.stringify({type:"retire",nonce,proof:proof("retire")})+"\n"));
    socket.on("data",chunk=>{
      if(accepted) return;
      buffer+=chunk;
      if(buffer.length>1024) return socket.destroy();
      if(!buffer.includes("\n")) return;
      try {
        const frame=JSON.parse(buffer);
        if(frame.type!=="idle" || frame.proof!==proof("idle",nonce)) return socket.destroy();
        socket.setTimeout(0);
        socket.unref();
        accepted=commit();
        if(!accepted) socket.destroy();
        resolve(accepted);
      } catch(error) {socket.destroy();reject(error);}
    });
  });
}
