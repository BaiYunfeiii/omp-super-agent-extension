// Trusted, same-machine adapter example. The platform-specific code must verify
// sender identity, deduplicate webhook/backfill IDs and remove its own echoes.
// Run with Bun. OSA may wake a Router and call its configured model. No platform
// messages are sent here. For a queued receipt, replay the exact event to read
// the committed result. A split request can return multiple ticket IDs in ids.
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const cli=fileURLToPath(new URL("../bin/osa.mjs",import.meta.url));
function call(op,payload) {
  const r=spawnSync(process.execPath,[cli,"listener."+op,"-"],{
    input:JSON.stringify(payload),encoding:"utf8",windowsHide:true,timeout:60000,
  });
  if(r.error) throw r.error;
  if(r.status!==0) throw Error(r.stderr.trim() || "osa exited "+r.status);
  return JSON.parse(r.stdout);
}
export const ingest=verifiedEvent=>call("ingest",verifiedEvent);

// send() should use operationId as the platform idempotency key where available.
// If a post may already exist, do not retry it without reconciliation.
export async function deliverOne(source,send) {
  const [message]=call("pull",{source}).messages;
  if(!message) return null;
  const ref={source,operationId:message.operationId,claim:message.claim};
  const check=call("check",ref);
  if(!check.allowed) return check;
  let result;
  try {
    const externalId=await send(message);
    result=externalId ? {status:"done",externalId:String(externalId)} : {status:"unknown"};
  } catch {
    result={status:"unknown",reason:"平台发送结果不明，请核对后处理"};
  }
  return call("settle",{...ref,...result});
}

if(import.meta.main) {
  const [action,source]=process.argv.slice(2);
  let result;
  if(action==="ingest") result=ingest(JSON.parse(await Bun.stdin.text()));
  else if(action==="outbox" && source) result=call("outbox",{source});
  else if(action==="simulate-send" && source) {
    // Only use this in an isolated demo profile: it acknowledges one real queue item.
    result=await deliverOne(source,async m=>{
      console.error("[模拟，未外发]",JSON.stringify(m));
      return "simulated-"+m.operationId;
    });
  } else throw Error("Usage: bun examples/listener.mjs ingest | outbox SOURCE | simulate-send SOURCE");
  console.log(JSON.stringify(result,null,2));
}
