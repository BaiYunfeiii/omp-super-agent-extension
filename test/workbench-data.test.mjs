import {expect,test} from "bun:test";
import {appendFileSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join} from "node:path";
import {openStore} from "../src/store.mjs";
import {submitWorkerReport} from "../src/report-guard.mjs";
import {applySettings,boardData,settingsData,ticketData,workbenchAction} from "../src/workbench-data.mjs";

function withStore(check) {
  const parent=realpathSync.native(tmpdir()),home=mkdtempSync(join(parent,"osa-workbench-data-"));
  const root=join(home,"project");
  mkdirSync(root);
  const store=openStore(join(home,"state"));
  try {
    store.run("project",{name:"project",root});
    const create=goal=>store.run("create",{project:"project",goal}).id;
    const launch=id=>{
      const launcher={kind:"launcher",pid:process.pid};
      const {token}=store.run("reserve",{id},launcher);
      const file=join(home,id+".jsonl");
      const worker={kind:"worker",token,pid:process.pid,launcher:process.pid,sid:id+"-session",file,cwd:root};
      store.run("bind",{id},{...worker,kind:"launch-child"});
      return worker;
    };
    check({store,create,launch,home,root});
  } finally {
    store.close();
    if(dirname(home)===parent && basename(home).startsWith("osa-workbench-data-"))
      rmSync(home,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}
const message=(role,text,extra={})=>JSON.stringify({type:"message",message:{role,content:[{type:"text",text}],...extra}})+"\n";

test("only the matching ticket detail exposes rejected drafts, newest first, without the private batch key",()=>{
  withStore(({store,create,launch})=>{
    const id=create("failed report"),other=create("unrelated");
    const worker=launch(id),raw='{"summary":"PRIVATE_DRAFT","checks":[]}';
    expect(()=>submitWorkerReport(store,id,worker,raw,"turn")).toThrow();
    expect(()=>submitWorkerReport(store,id,worker,"{bad","turn")).toThrow();
    const detail=ticketData(store,id);
    expect(detail.reportFailures.map(f=>f.raw)).toEqual(["{bad",raw]);
    expect(detail.reportFailures[1].error).toContain("checks");
    expect(JSON.stringify(detail)).not.toContain(worker.token);
    expect(ticketData(store,other).reportFailures).toEqual([]);
    expect(JSON.stringify(boardData(store))).not.toContain("PRIVATE_DRAFT");
    expect(()=>submitWorkerReport(store,id,worker,"next","another-turn")).toThrow();
    expect(ticketData(store,id).reportFailures.map(f=>f.raw)).toEqual(["next"]);
  });
});

test("board projects the five lanes without process or authority records",()=>{
  withStore(({store,create,launch,root})=>{
    const done=create("done");
    store.run("report",{id:done,summary:"delivery",checks:"checked"});
    store.run("accept",{id:done,version:"V1"});
    const attention=create("attention"),stopped=create("stopped"),queued=create("queued"),running=create("running");
    store.run("pause",{id:attention,text:"明确暂停"});
    store.run("stop",{id:stopped});
    store.run("run",{id:queued});
    const worker=launch(running);
    store.run("run",{id:running});
    expect(store.run("claim",{id:running},worker)).not.toBeNull();
    const board=boardData(store);
    expect(board.projects).toEqual([{name:"project",root}]);
    expect(Object.fromEntries(board.tickets.map(row=>[row.goal,row.column]))).toEqual({
      done:"done",attention:"attention",stopped:"stopped",queued:"queue",running:"running",
    });
    expect(JSON.stringify(board)).not.toContain(worker.token);
    expect(board.tickets.find(row=>row.id===running)).not.toHaveProperty("access");
  });
});

test("history and session pages are stable when newer entries arrive and redact internal records",()=>{
  withStore(({store,create,launch})=>{
    const id=create("investigate");
    const worker=launch(id);
    let transcript=JSON.stringify({type:"session",id:worker.sid,cwd:worker.cwd})+"\n";
    transcript+=message("user","OSA_WORK {INTERNAL_WORK}");
    transcript+=message("user","OSA_HANDOFF {INTERNAL_HANDOFF}");
    transcript+=message("user","INTERNAL_AGENT_MATERIAL",{attribution:"agent"});
    transcript+=message("toolResult","INTERNAL_TOOL_MATERIAL");
    // A large internal tool entry exercises a JSONL record split across chunks.
    transcript+=message("toolResult","x".repeat(90000));
    for(let i=0;i<54;i++) {
      transcript+=message(i%2===0?"user":"assistant","chat-"+i);
      store.log(id,"progress",{text:"progress-"+i,token:"INTERNAL_LOG_TOKEN",argv:["INTERNAL_ARG"]});
    }
    writeFileSync(worker.file,transcript);
    const first=ticketData(store,id);
    expect(first.history).toHaveLength(40);
    expect(first.messages).toHaveLength(40);
    expect(first.messages[0].text).toBe("chat-14");
    expect(first.messages.at(-1).text).toBe("chat-53");
    expect(first.history.at(-1).text).toBe("progress-53");
    appendFileSync(worker.file,message("user","after pagination start"));
    store.log(id,"progress",{text:"after pagination start"});
    const older=ticketData(store,id,{historyBefore:first.nextHistory,messagesBefore:String(first.nextMessages)});
    expect(older.history.some(item=>item.text==="progress-13")).toBe(true);
    expect(older.messages.map(item=>item.text)).toEqual(Array.from({length:14},(_,i)=>"chat-"+i));
    expect(older.nextMessages).toBeNull();
    const json=JSON.stringify([first,older]);
    for(const secret of [worker.token,"INTERNAL_WORK","INTERNAL_HANDOFF","INTERNAL_AGENT_MATERIAL","INTERNAL_TOOL_MATERIAL","INTERNAL_LOG_TOKEN","INTERNAL_ARG"])
      expect(json).not.toContain(secret);
    expect(()=>ticketData(store,id,{messagesBefore:"unsafe"})).toThrow();
  });
});

test("ticket action schemas reject raw operations and stale answers while recording the correct answer",()=>{
  withStore(({store,create})=>{
    const id=create("choose");
    workbenchAction(store,id,{action:"run"});
    const t=store.run("ask",{id,text:"选择方案？"});
    expect(()=>workbenchAction(store,id,{action:"write",path:"bad"})).toThrow();
    expect(()=>workbenchAction(store,id,{action:"answer",question:t.question.id,text:"同意",extra:1})).toThrow();
    expect(()=>workbenchAction(store,id,{action:"answer",question:t.question.id,text:"同意",rev:t.rev-1})).toThrow();
    expect(()=>workbenchAction(store,id,{action:"answer",question:"Q999",text:"同意"})).toThrow();
    const result=workbenchAction(store,id,{action:"answer",question:t.question.id,text:"同意",rev:t.rev});
    expect(result.ticket.question).toBeNull();
    expect(result.ticket.column).toBe("queue");
    expect(store.run("show",{id}).decisions.at(-1).text).toBe("同意");
  });
});

test("failed acceptance still records withdrawal of changed delivery evidence",()=>{
  withStore(({store,create,root})=>{
    const id=create("verify version");
    const file=join(root,"result.txt");
    writeFileSync(file,"before");
    const t=store.run("report",{id,summary:"done",checks:"checked",files:["result.txt"]});
    writeFileSync(file,"after");
    expect(()=>workbenchAction(store,id,{action:"accept",version:"V1",rev:t.rev})).toThrow();
    const changed=store.run("show",{id});
    expect(changed.phase).toBe("paused");
    expect(changed.delivery).toBeNull();
  });
});

test("settings are changed through existing operations and command arguments only appear in settings",()=>{
  withStore(({store,create,root})=>{
    const executable=join(root,"verify.exe");
    writeFileSync(executable,"fixture");
    const settings=applySettings(store,{scope:"project",project:"project",workspace:{mode:"current",guide:"验收说明"},
      permissions:{commands:{verify:{executable,args:["UNEXPOSED_ARG"]}}},dispatch:{split:"together"}});
    expect(settings.workspace.mode).toBe("current");
    expect(settings.workspace.guide).toBe("验收说明");
    expect(settings.dispatch.split).toBe("together");
    expect(settings.permissions.commands.verify.args).toEqual(["UNEXPOSED_ARG"]);
    expect(settings.permissions.commands.verify).not.toHaveProperty("digest");
    expect(applySettings(store,{scope:"personal",notify:"blocked"}).personal.notify).toBe("blocked");
    const id=create("new");
    expect(ticketData(store,id).ticket.access.commands).toEqual(["verify"]);
    expect(JSON.stringify({board:boardData(store),ticket:ticketData(store,id)})).not.toContain("UNEXPOSED_ARG");
    expect(()=>applySettings(store,{scope:"project",project:"project",workspace:{guide:"do not persist"},dispatch:{split:"invalid"}})).toThrow();
    expect(settingsData(store,"project").workspace.guide).toBe("验收说明");
  });
});

test("stale browser settings cannot restore permissions revoked through another entry point",()=>{
  withStore(({store,root})=>{
    const executable=join(root,"verify.exe");
    writeFileSync(executable,"fixture");
    const permissions={write:"worktree",commands:{verify:{executable,args:["check"]}}};
    applySettings(store,{scope:"project",project:"project",permissions});
    const browser=settingsData(store,"project");
    store.run("project.settings",{project:"project",permissions:{write:"readonly",commands:{}}});
    const revoked=settingsData(store,"project");
    expect(revoked.versions.project).not.toBe(browser.versions.project);
    expect(()=>applySettings(store,{scope:"project",project:"project",permissions:browser.permissions,
      workspace:{guide:"stale change"},expectedVersion:browser.versions.project})).toThrow("设置已变化");
    expect(settingsData(store,"project").permissions).toEqual(revoked.permissions);
    expect(settingsData(store,"project").workspace.guide).toBeNull();
    const saved=applySettings(store,{scope:"project",project:"project",workspace:{guide:"fresh change"},
      expectedVersion:revoked.versions.project});
    expect(saved.workspace.guide).toBe("fresh change");
    expect(saved.permissions).toEqual(revoked.permissions);
    const cliPolicy={scope:"project",project:"project",patch:{split:"together"}};
    const preview=store.run("policy.preview",cliPolicy);
    store.run("policy.apply",{...cliPolicy,expectedVersion:preview.version});
    expect(()=>applySettings(store,{scope:"project",project:"project",dispatch:{split:"independent"},
      expectedVersion:saved.versions.project})).toThrow("设置已变化");
    expect(settingsData(store,"project").dispatch.split).toBe("together");
  });
});

test("the personal settings revision is checked independently of project changes",()=>{
  withStore(({store})=>{
    const opened=settingsData(store,"project");
    const personal=applySettings(store,{scope:"personal",notify:"blocked",expectedVersion:opened.versions.personal});
    expect(personal.versions.personal).not.toBe(opened.versions.personal);
    expect(personal.versions.project).toBe(opened.versions.project);
    expect(()=>applySettings(store,{scope:"personal",notify:"progress",expectedVersion:opened.versions.personal}))
      .toThrow("设置已变化");
    expect(settingsData(store).personal.notify).toBe("blocked");
  });
});
