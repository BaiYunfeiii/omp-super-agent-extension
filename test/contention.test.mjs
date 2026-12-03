import {test,expect} from "bun:test";
import {existsSync,mkdirSync,mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {join,dirname,basename} from "node:path";
import {tmpdir} from "node:os";
import {openStore} from "../src/store.mjs";

test("P4 / S6 separate processes compete for one directory and one answer",async()=>{
  const root=mkdtempSync(join(tmpdir(),"osa-race-"));
  const home=join(root,"state"),dir=join(root,"work");
  mkdirSync(dir);
  const store=openStore(home),{run}=store;
  const processes=[];
  try {
    run("project",{name:"demo",root:dir});
    const a=run("create",{project:"demo",goal:"first"}).id;
    const b=run("create",{project:"demo",goal:"second"}).id;
    run("prepare",{id:a});run("prepare",{id:b});
    run("run",{id:a});
    const question=run("ask",{id:a,text:"选择哪种布局？"}).question.id;
    run("listener.register",{source:"chat",project:"demo",spaces:["room"],actors:["me"]});
    run("listener.bind",{source:"chat",space:"room",thread:"topic",id:a});
    const event={version:1,source:"chat",space:"room",thread:"topic",eventId:"m1",
      actor:{id:"me",kind:"person"},kind:"answer",question,text:"third"};
    const code=`
      import {openStore} from "./src/store.mjs";
      import {writeFileSync,existsSync} from "node:fs";
      const [home,gate,label,payload]=process.argv.slice(1);
      const db=openStore(home);
      writeFileSync(gate+label,"ready");
      while(!existsSync(gate)) await Bun.sleep(10);
      const [op,p,actor]=JSON.parse(payload);
      try {
        const result=db.run(op,p,actor);
        console.log(result.status==="stale"?"stale":"ok");
      } catch(e) { console.log(e.message); }
      finally {db.close();}
    `;
    async function race(tag,cases) {
      const gate=join(root,tag);
      const children=cases.map((args,i)=>Bun.spawn([process.execPath,"-e",code,home,gate,String(i),JSON.stringify(args)],
        {cwd:join(import.meta.dir,".."),stdout:"pipe",stderr:"inherit",windowsHide:true}));
      processes.push(...children);
      for(let n=0; !cases.every((_,i)=>existsSync(gate+i)); n++){
        if(n>500) throw Error("start barrier timed out");
        await Bun.sleep(20);
      }
      writeFileSync(gate,"go");
      return Promise.all(children.map(async p=>{
        expect(await p.exited).toBe(0);
        return (await new Response(p.stdout).text()).trim();
      }));
    }
    const answers=await race("answer",[
      ["answer",{id:a,question,text:"first"},{kind:"local",actor:"operator",source:"router-terminal"}],
      ["answer",{id:a,question,text:"second"},{kind:"local",actor:"operator",source:"cli"}],
      ["listener.ingest",event],
    ]);
    expect(answers.filter(x=>x==="ok")).toHaveLength(1);
    expect(answers.every(x=>x==="ok" || x==="stale" || x.includes("失效"))).toBe(true);
    const t=run("show",{id:a});
    expect(t.decisions).toHaveLength(1);
    expect(t.pending).toHaveLength(1);
    expect(run("listener.ingest",event).duplicate).toBe(true);
    const launch={kind:"launcher",pid:process.pid};
    const claims=await race("reserve",[["reserve",{id:a},launch],["reserve",{id:b},launch]]);
    expect(claims.filter(x=>x==="ok")).toHaveLength(1);
    expect(claims.some(x=>x.includes("重叠"))).toBe(true);
  } finally {
    for(const p of processes) if(p.exitCode===null) p.kill();
    await Promise.allSettled(processes.map(p=>p.exited));
    store.close();
    if(dirname(root)===tmpdir() && basename(root).startsWith("osa-race-"))
      rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
},30000);
