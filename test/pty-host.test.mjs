import {test,expect} from "bun:test";
import {createHmac,randomBytes,randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {setTimeout as sleep} from "node:timers/promises";

// Isolate ConPTY lifetime from OMP and HTTP. This relay starts the detached host
// on its first run and can be killed without running any shutdown handlers.
const relay=`
  const {spawn}=require("node:child_process");
  if(process.env.START==="1"){
    const host=spawn(process.execPath,["src/pty-host.mjs",process.execPath,"-e",process.env.FIXTURE],
      {detached:true,windowsHide:true,stdio:"ignore"});
    host.unref();
    console.log(JSON.stringify({type:"host",pid:host.pid}));
  }
  function attach(){
    const s=require("node:net").connect(process.env.OSA_PIPE);
    s.once("error",e=>{
      if(e.code==="ENOENT" || e.code==="ECONNREFUSED") setTimeout(attach,30);
    });
    s.once("connect",()=>{
      process.stdin.pipe(s).pipe(process.stdout);
      s.once("close",()=>process.exit());
    });
  }
  attach();
`;
const fixture=`
  process.stdin.setRawMode(true);
  process.stdin.on("data",data=>{
    if(data.toString().includes("q")) process.exit(0);
    console.log("received-"+data);
  });
  const id=require("node:crypto").randomUUID();
  process.stdout.write("\\x1b[?1049h\\x1b[2J\\x1b[H");
  console.log("session-"+id);
  setInterval(()=>console.log("tick-"+Date.now()),80);
  setTimeout(()=>process.exit(2),20000);
`;

test("detached PTY survives relay SIGKILL, authenticates reconnect and arbitrates keyboard and resize",async()=>{
  const name="osa-"+randomUUID();
  const pipe=process.platform==="win32"?"\\\\.\\pipe\\"+name:join(tmpdir(),name);
  const secret=randomBytes(32).toString("hex"), children=[];
  const sign=value=>createHmac("sha256",secret).update(value).digest("hex");
  const hello=()=>{
    const nonce=randomBytes(32).toString("hex");
    return {type:"hello",nonce,proof:sign("client:"+nonce)};
  };
  function connect(start=false,auth=hello()) {
    const child=spawn("node",["-e",relay],{windowsHide:true,stdio:["pipe","pipe","inherit"],
      env:{...process.env,OSA_PIPE:pipe,OSA_SECRET:secret,OSA_AUTO_ACTION:"test",FIXTURE:fixture,START:start?"1":"0"}});
    children.push(child);
    const send=msg=>child.stdin.write(JSON.stringify(msg)+"\n");
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    async function read(type) {
      for(;;) {
        const {done,value}=await lines.next();
        if(done) return null;
        const msg=JSON.parse(value);
        if(msg.type===type) return msg;
      }
    }
    send(auth);
    return {child,send,read,auth};
  }
  try {
    const first=connect(true);
    const host=await first.read("host");
    const original=await first.read("snapshot");
    expect(original.writer).toBe(true);
    expect(original.proof).toBe(sign("host:"+first.auth.nonce));
    let data=original.data;
    while(!data.includes("tick-")) data+=(await first.read("output")).data;
    const sid=data.match(/session-([a-f0-9-]{36})/)[1];
    const gone=once(first.child,"exit");
    first.child.kill("SIGKILL");
    await gone;
    const from=Date.now();
    await sleep(500);
    const to=Date.now();
    expect(await connect(false,first.auth).read("snapshot")).toBeNull();
    expect(await connect(false,{...hello(),proof:"0".repeat(64)}).read("snapshot")).toBeNull();
    const second=connect(), resumed=await second.read("snapshot");
    expect(resumed.writer).toBe(true);
    expect(resumed.pid).toBe(original.pid);
    const retire=()=>{
      const nonce=randomBytes(32).toString("hex");
      return {type:"retire",nonce,proof:sign("retire:"+nonce)};
    };
    expect(await connect(false,retire()).read("idle")).toBeNull();
    expect(resumed.data).toContain(sid);
    expect([...resumed.data.matchAll(/tick-(\d{13})/g)].some(([,t])=>+t>=from && +t<=to)).toBe(true);
    const viewer=connect();
    expect((await viewer.read("snapshot")).writer).toBe(false);
    const broken=connect();
    expect((await broken.read("snapshot")).writer).toBe(false);
    broken.child.stdin.write("invalid json\n");
    expect(await broken.read("exit")).toBeNull();
    viewer.send({type:"resize",cols:55,rows:17});
    expect((await viewer.read("control")).writer).toBe(false);
    viewer.send({type:"input",data:"q"});
    expect((await viewer.read("control")).writer).toBe(false);
    viewer.send({type:"claim"});
    expect((await viewer.read("control")).writer).toBe(false);
    second.send({type:"release"});
    expect((await viewer.read("control")).writer).toBe(false);
    viewer.send({type:"claim"});
    expect((await viewer.read("control")).writer).toBe(true);
    viewer.send({type:"resize",cols:90,rows:25});
    expect(await second.read("resize")).toEqual({type:"resize",cols:90,rows:25});
    viewer.send({type:"input",data:"x"});
    let output="";
    while(!output.includes("received-x")) output+=(await second.read("output")).data;
    second.child.kill();
    // A read-only connection also keeps the terminal alive.
    viewer.send({type:"release"});
    expect((await viewer.read("control")).writer).toBe(false);
    expect(await connect(false,retire()).read("idle")).toBeNull();
    viewer.child.kill();
    expect(await connect(false,retire()).read("idle")).toBeNull();
    await sleep(2200);
    expect(await connect(false,{...retire(),proof:"0".repeat(64)}).read("idle")).toBeNull();
    const probe=connect(false,retire());
    expect((await probe.read("idle")).proof).toBe(sign("idle:"+probe.auth.nonce));
    expect(await connect().read("snapshot")).toBeNull();
    // Losing the DB idle check releases the host-side reservation.
    const closed=once(probe.child,"exit");
    probe.child.kill();
    await closed;
    const final=connect();
    expect((await final.read("snapshot")).pid).toBe(original.pid);
    final.send({type:"input",data:"q"});
    expect((await final.read("exit")).code).toBe(0);
    let goneHost=false;
    for(let i=0;i<50 && !goneHost;i++) {
      try {process.kill(host.pid,0);await sleep(100);}
      catch(error) {goneHost=error.code==="ESRCH";}
    }
    expect(goneHost).toBe(true);
  } finally {
    for(const child of children) if(child.exitCode===null && child.signalCode===null) child.kill();
  }
},25000);
