import {Database} from "bun:sqlite";
import {expect,test} from "bun:test";
import {mkdirSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {checkDir,identity,now} from "../src/common.mjs";
import {configureAccess} from "../src/access.mjs";
import {runValidationCommand} from "../src/validation-command.mjs";
import {initWorkflow,pending} from "../src/workflow.mjs";
import {prepareWorkspace} from "../src/workspace.mjs";
import {initReportGuard,submitWorkerReport} from "../src/report-guard.mjs";

async function fixture(args,check) {
  const parent=resolve(tmpdir()),root=mkdtempSync(join(parent,"osa-validation-")),db=new Database(":memory:");
  const project=join(root,"project");
  const actor={kind:"worker",token:"fixture",sid:"fixture",pid:process.pid};
  try {
    mkdirSync(project);
    initWorkflow(db);
    const ws=prepareWorkspace({root:project,home:join(root,"state"),id:"T1",mode:"existing"});
    const ticket={id:"T1",phase:"working",revision:1,dir:ws.dir,dirIdentity:identity(ws.dir),workspace:ws};
    const rules=configureAccess({commands:{validate:{executable:process.execPath,args}}});
    db.query("INSERT INTO actions VALUES ('turn','T1',1,'running',?,'{\"reason\":\"explicit\"}',?)")
      .run(actor.token,now());
    const api={db,get:()=>structuredClone(ticket),
      verify(t,a){if(a!==actor) throw Error("not bound");checkDir(t);},
      effective:()=>({writable:true}),access:()=>rules,owner:()=>actor,
      log(){},save(t){Object.assign(ticket,t);}};
    await check({api,ticket,actor,rules});
  } finally {
    db.close();
    if(dirname(root)===parent && basename(root).startsWith("osa-validation-"))
      rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}

test("configured validation runs fixed argv in the work directory and bounds output",async()=>{
  const script="console.log(process.cwd()); console.log('x'.repeat(50000)); process.exitCode=7";
  await fixture(["-e",script],async({api,ticket,actor})=>{
    const path={id:"T1",name:"validate"};
    await expect(runValidationCommand(api,{...path,args:["--version"]},actor)).rejects.toThrow("名称");
    await expect(runValidationCommand(api,{...path,name:"unlisted"},actor)).rejects.toThrow("未授权");
    expect(pending(api.db,"T1")).toHaveLength(1);
    const result=await runValidationCommand(api,path,actor);
    expect(result.exitCode).toBe(7);
    expect(result.output).toStartWith(ticket.dir);
    expect(Buffer.byteLength(result.output)).toBe(32*1024);
    expect(result.truncated).toBe(true);
    expect(api.db.query("SELECT state FROM actions WHERE action=?").get(result.action).state).toBe("done");
    expect(pending(api.db,"T1").map(job=>job.action)).toEqual(["turn"]);
  });
});

test("a running command is stopped and left for reconciliation when revoked",async()=>{
  await fixture(["-e","setInterval(()=>{}, 1000)"],async({api,ticket,actor,rules})=>{
    const job=runValidationCommand(api,{id:"T1",name:"validate"},actor);
    const command=pending(api.db,"T1").find(row=>row.detail.command);
    expect(command.detail.pid).toBeGreaterThan(0);
    rules.commands={};ticket.revision++;
    await expect(job).rejects.toThrow("未授权");
    expect(ticket.phase).toBe("check");
    expect(pending(api.db,"T1").map(job=>job.state)).toEqual(["check","check"]);
  });
});

test("a late validation exit preserves the report stop, command evidence and queued feedback",async()=>{
  await fixture(["-e","setInterval(()=>{},1000)"],async({api,ticket,actor})=>{
    initReportGuard(api.db);
    const job=runValidationCommand(api,{id:"T1",name:"validate"},actor);
    const command=pending(api.db,"T1").find(row=>row.detail.command);
    api.db.query("INSERT INTO actions VALUES ('feedback','T1',1,'queued',NULL,?,?)")
      .run(JSON.stringify({reason:"feedback"}),now());
    for(let i=1;i<=3;i++)
      expect(()=>submitWorkerReport(api,"T1",actor,"bad","turn")).toThrow(i+"/3");
    await expect(job).rejects.toThrow();
    expect(ticket.phase).toBe("check");
    expect(ticket.reason).toContain("停止自动重试");
    const rows=pending(api.db,"T1");
    expect(rows.map(row=>row.state)).toEqual(["check","check","queued"]);
    expect(rows[1].detail).toEqual(command.detail);
  });
});

test("a modified executable fingerprint prevents launch without leaving a running attempt",async()=>{
  await fixture(["-e","throw Error('must not execute')"],async({api,actor,rules})=>{
    rules.commands.validate.digest="0".repeat(64);
    await expect(runValidationCommand(api,{id:"T1",name:"validate"},actor)).rejects.toThrow("文件已变化");
    const attempt=api.db.query("SELECT state, detail FROM actions WHERE action <> 'turn'").get();
    expect(attempt.state).toBe("cancelled");
    expect(JSON.parse(attempt.detail).pid).toBeUndefined();
  });
});
