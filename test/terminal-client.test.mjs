import {expect,test} from "bun:test";
import {mkdtempSync,mkdirSync,writeFileSync} from "node:fs";
import {rm} from "node:fs/promises";
import {basename,dirname,join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {setTimeout as sleep} from "node:timers/promises";
import {openStore} from "../src/store.mjs";
import {linkTerminal} from "../src/terminal-client.mjs";

async function until(read) {
  for(let i=0;i<200;i++) {
    const value=read();
    if(value) return value;
    await sleep(25);
  }
  throw Error("Timed out waiting for terminal");
}

test("Bun client authenticates the hosted launcher, shares input and fences replaced owners",async()=>{
  const parent=resolve(tmpdir()),root=mkdtempSync(join(parent,"osa-terminal-link-"));
  const project=join(root,"project"),file=join(root,"history.jsonl");
  const entry=join(root,"entry.mjs"),mock=join(root,"mock.mjs");
  mkdirSync(project);
  writeFileSync(file,[{type:"session",id:"fixture",cwd:project},{type:"message",message:{role:"user"}}].map(JSON.stringify).join("\n"));
  // Keep the real CLI, SQLite reserve/bind and Node PTY. Replace only OMP.
  writeFileSync(entry,`
    process.env.OSA_OMP_CLI=${JSON.stringify(mock)};
    await import(${JSON.stringify(new URL("../bin/osa.mjs",import.meta.url).href)});
  `);
  writeFileSync(mock,`
    if(process.env.OSA_SECRET || process.env.OSA_PIPE || process.env.OSA_HOST_SID) throw Error("host credentials leaked");
    if(process.argv[2]==="session") {
      console.log(JSON.stringify({held:[],unknown:[]}));
      process.exit(0);
    }
    const {openStore}=await import(${JSON.stringify(new URL("../src/store.mjs",import.meta.url).href)});
    const store=openStore(),id=process.env.OSA_TICKET;
    store.run("bind",{id},{kind:"launch-child",launcher:+process.env.OSA_LAUNCHER,
      token:process.env.OSA_TOKEN,pid:process.pid,cwd:process.cwd(),
      sid:process.argv[process.argv.indexOf("--resume")+1],file:${JSON.stringify(file)}});
    store.close();
    process.stdin.setRawMode(true);
    process.stdin.on("data",data=>{
      if(String(data).includes("q")) process.exit(0);
      console.log("accepted-"+data);
    });
    console.log("fixture-ready");
    setTimeout(()=>process.exit(2),18000);
  `);
  const store=openStore(join(root,"state")),controllers=[];
  store.run("project",{name:"fixture",root:project});
  const {id}=store.run("create",{project:"fixture",goal:"test"});
  const launcher={kind:"launcher",pid:process.pid};
  const {token}=store.run("reserve",{id},launcher);
  store.run("bind",{id},{kind:"launch-child",launcher:process.pid,token,pid:process.pid,
    cwd:project,sid:"fixture",file});
  store.run("exit",{id,clean:true},{...launcher,token});

  async function attach() {
    const controller=new AbortController(),frames=[];
    controllers.push(controller);
    const client={frames,controller};
    client.send=await linkTerminal({store,id,entry,signal:controller.signal,
      receive:frame=>frames.push(frame),closed:error=>{client.closed={error};}});
    await until(()=>client.closed || frames.length);
    return client;
  }
  const change=(table,field,value)=>store.db.query("UPDATE "+table+" SET "+field+"=? WHERE id=?").run(value,id);
  try {
    const a=await attach();
    expect(a.frames[0]).toMatchObject({type:"snapshot",writer:true});
    expect(a.frames[0].proof).toBeUndefined();
    await until(()=>a.frames.map(f=>f.data).join("").includes("fixture-ready"));
    const b=await attach();
    expect(b.frames[0]).toMatchObject({type:"snapshot",writer:false,pid:a.frames[0].pid});
    b.send({type:"input",data:"q"});
    await until(()=>b.frames.some(f=>f.type==="control" && !f.writer));
    a.controller.abort();
    await until(()=>b.frames.filter(f=>f.type==="control").length>=2);
    b.send({type:"claim"});
    await until(()=>b.frames.some(f=>f.type==="control" && f.writer));
    b.send({type:"input",data:"x"});
    await until(()=>b.frames.map(f=>f.data).join("").includes("accepted-x"));

    const owner=store.owner(id);
    change("owners","seen","2000-01-01T00:00:00Z");
    b.send({type:"input",data:"q"});
    expect((await until(()=>b.closed)).error).toContain("核对");
    change("owners","seen",owner.seen);
    const {secret}=store.db.query("SELECT secret FROM terminals WHERE id=?").get(id);
    change("terminals","secret","wrong-key");
    const badKey=await attach();
    expect(badKey.closed.error).toContain("核对");
    expect(badKey.frames).toHaveLength(0);
    change("terminals","secret",secret);
    change("owners","launcher",process.pid);
    const badPid=await attach();
    expect(badPid.closed.error).toContain("核对");
    expect(badPid.frames).toHaveLength(0);
    change("owners","launcher",owner.launcher);

    const rotate=token=>{
      change("owners","token",token);
      change("terminals","token",token);
    };
    const stale=await attach();
    rotate("replacement");
    stale.send({type:"input",data:"q"});
    expect((await until(()=>stale.closed)).error).toContain("核对");
    rotate(owner.token);
    const c=await attach();
    expect(c.frames[0].pid).toBe(owner.launcher);
    c.send({type:"claim"});
    await until(()=>c.frames.some(f=>f.type==="control" && f.writer));
    c.send({type:"input",data:"q"});
    await until(()=>!store.owner(id));
    await until(()=>c.closed);
    expect(store.db.query("SELECT * FROM terminals").all()).toHaveLength(0);
  } finally {
    for(const controller of controllers) controller.abort();
    // Finalize Bun's temporary SQLite statements before deleting a Windows DB.
    Bun.gc(true);
    store.close();
    if(dirname(root)===parent && basename(root).startsWith("osa-terminal-link-")) {
      // Windows releases the launcher's working directory after SQLite exit.
      for(let i=0;;i++) {
        try {await rm(root,{recursive:true,force:true});break;}
        catch(error) {
          if(i>=50 || !["EBUSY","EPERM","ENOTEMPTY"].includes(error.code)) throw error;
          await sleep(100);
        }
      }
    }
  }
},35000);
