// Windows. Use the real OMP TUI and shared ticket operations in a disposable profile.
// Run with .runtime/node_modules/bun/bin/bun.exe test/alert-terminal.mjs .runtime/node_modules
import assert from "node:assert/strict";
import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {stripVTControlCharacters} from "node:util";
import {withTerminals} from "../experiments/terminal/fixture.mjs";
import {openStore} from "../src/store.mjs";

await withTerminals(import.meta.path, root => {
  process.env.OSA_HOME=join(root,"state");
  // Count calls at the actual UI boundary. Counting occurrences in a terminal
  // repaint would mistake redrawing a visible notice for sending it again.
  const entry=join(root,"ready.ts");
  const product=join(import.meta.dir,"../index.ts").replaceAll("\\","/");
  writeFileSync(entry,`
    import {appendFileSync,writeFileSync} from "node:fs";
    import osa from ${JSON.stringify(product)};
    export default pi=>{
      const observed=Object.create(pi);
      observed.registerCommand=(name,opts)=>pi.registerCommand(name,{...opts,handler:(args,ctx)=>{
        const ui=Object.create(ctx.ui);
        ui.notify=(message,...rest)=>{
          appendFileSync("notifications",JSON.stringify(message)+"\\n");
          return ctx.ui.notify(message,...rest);
        };
        return opts.handler(args,Object.create(ctx,{ui:{value:ui}}));
      }});
      osa(observed);
      pi.on("session_start",(_,ctx)=>writeFileSync("ready",JSON.stringify({
        id:ctx.sessionManager.getSessionId(),tty:!!process.stdin.isTTY,ui:ctx.hasUI,pid:process.pid
      })));
    };
  `);
  return entry;
}, async ({root,open})=>{
  const api=openStore(process.env.OSA_HOME);
  const {run}=api;
  const dir=join(root,"project");
  mkdirSync(dir);
  const wait=async (tty,needle)=>{
    for(let i=0;i<100;i++) {
      if(stripVTControlCharacters(tty.tail()).includes(needle)) return;
      await Bun.sleep(60);
    }
    throw Error("Missing "+needle+" in "+stripVTControlCharacters(tty.tail()).slice(-1500));
  };
  const notices=name=>readFileSync(join(root,name,"notifications"),"utf8").trim().split("\n").map(JSON.parse);
  const single="T1 验收后有 1 条新反馈，请查看 /osa show T1";
  try {
    run("project",{name:"example",root:dir});
    const {id}=run("create",{project:"example",goal:"review"});
    run("report",{id,summary:"fixture",checks:"fixture"});
    run("accept",{id,version:"V1"});
    const quiet=run("create",{project:"example",goal:"quiet"}).id;
    const change={scope:"ticket",id:quiet,patch:{notify:"blocked"}};
    const preview=run("policy.preview",change);
    run("policy.apply",{...change,expectedVersion:preview.version});
    run("report",{id:quiet,summary:"fixture",checks:"fixture"});
    run("accept",{id:quiet,version:"V1"});
    const first=await open("first");
    first.write("/osa router");
    await wait(first,"Router");
    run("feedback",{id:quiet,text:"private follow-up"});
    await wait(first,"历史已验收");
    await Bun.sleep(1200);
    run("feedback",{id,text:"private follow-up"});
    await wait(first,"验收后有 1 条新反馈");
    await Bun.sleep(2200);
    assert.deepEqual(notices("first"),[single]);
    run("feedback",{id,text:"private follow-up"});
    await wait(first,"2 条反馈待处理");
    await Bun.sleep(2200);
    assert.deepEqual(notices("first"),[single,single]);
    assert.ok(!stripVTControlCharacters(first.tail()).includes("private follow-up"));
    const before=run("show",{id});
    assert.equal(before.phase,"accepted");
    assert.equal(before.pending.length,0);
    await first.close();
    const second=await open("second");
    second.write("/osa router");
    await wait(second,"验收后有 2 条新反馈");
    await Bun.sleep(2200);
    assert.deepEqual(notices("second"),["T1 验收后有 2 条新反馈，请查看 /osa show T1"]);
    assert.ok(!stripVTControlCharacters(second.tail()).includes("private follow-up"));
    assert.deepEqual(run("show",{id}),before);
    await second.close();
    console.log("PASS blocked stayed silent; two equal-text events notified once each; new Router summarized both once; no private text or queue changes");
  } finally { api.close(); }
});
