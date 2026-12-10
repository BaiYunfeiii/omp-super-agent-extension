import {routers,routerAction} from "../src/routers.mjs";

// Only use with the isolated acceptance store owned by the caller.
export async function closeRouters(store) {
  const deadline=Date.now()+25000;
  while(Date.now()<deadline) {
    const active=routers(store).filter(row=>row.runId);
    if(!active.length) {await Bun.sleep(1800);return;}
    for(const row of active) {
      if(row.presence==="online" && row.phase==="idle") {
        try {await routerAction(store,row.id,{action:"exit",runId:row.runId});}
        catch { /* A turn can begin between the snapshot and the stop request. */ }
      }
    }
    await Bun.sleep(150);
  }
  throw Error("Test Router did not exit: "+JSON.stringify(routers(store).map(r=>[r.id,r.presence,r.phase])));
}
