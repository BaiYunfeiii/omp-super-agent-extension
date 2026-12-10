import {afterEach, expect, test} from "bun:test";
import {execFileSync} from "node:child_process";
import {existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,unlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join} from "node:path";
import {openStore} from "../src/store.mjs";
import {local} from "../src/common.mjs";
import {deliver,prepareTicket} from "../src/delivery.mjs";
import {submitWorkerReport,reportFailures} from "../src/report-guard.mjs";

const parent=realpathSync.native(tmpdir()), fixtures=[];
afterEach(()=>{
  for(const {tmp,api} of fixtures.splice(0)) {
    api.close();
    if(dirname(tmp)!==parent || !basename(tmp).startsWith("osa-delivery-")) throw Error(tmp);
    rmSync(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

function fixture() {
  const tmp=mkdtempSync(join(parent,"osa-delivery-"));
  const root=join(tmp,"project"),api=openStore(join(tmp,"state"));
  fixtures.push({tmp,api});
  mkdirSync(root);
  api.run("project",{name:"fixture",root});
  const create=(options={})=>api.run("create",{project:"fixture",goal:"检查交付",mode:"existing",...options}).id;
  return {root,api,create};
}
const launch={kind:"launcher",pid:process.pid};
function bind(api,id) {
  const {dir}=prepareTicket(api,id);
  const {token}=api.run("reserve",{id},launch);
  const actor={token,launcher:process.pid,pid:process.pid,cwd:dir,sid:id+"-session",file:join(api.home,id+".jsonl")};
  api.run("bind",{id},{...actor,kind:"launch-child"});
  return {...actor,kind:"worker"};
}
const report=(api,id,params={},actor=local)=>
  api.run("report",{id,summary:"已检查",checks:"合成验证通过，未外发",...params},actor);
const accept=(api,id,version,actor=local)=>api.run("accept",{id,version},actor);

test("report errors identify the field and expected type before any delivery is created",()=>{
  const {api,create}=fixture(),id=create();
  for(const checks of [undefined,null,[],{},17,"  ","a\0b","x".repeat(16001)]) {
    expect(()=>report(api,id,{checks})).toThrow(/report\.checks.*字符串.*JSON/);
  }
  expect(()=>report(api,id,{summary:[]})).toThrow("report.summary");
  expect(()=>report(api,id,{files:"a"})).toThrow("report.files");
  expect(()=>report(api,id,{addressed:[1]})).toThrow("report.addressed");
  expect(api.get(id).delivery).toBeNull();
  expect(reportFailures(api,id)).toEqual([]);
});

test("a corrected third report keeps the original write and pins its evidence exactly once",()=>{
  const {api,create,root}=fixture(),id=create(),w=bind(api,id);
  api.run("grant",{id,path:"result.txt"});
  api.run("run",{id});
  api.run("claim",{id},w);
  api.run("write",{id,path:"result.txt",content:"original"},w);
  const send=raw=>submitWorkerReport(api,id,w,raw,"turn");
  expect(()=>send('{"summary":"original","checks":[]}')).toThrow("1/3");
  api.run("progress",{id,text:"保留成果"},w);
  expect(()=>send("invalid json")).toThrow("2/3");
  const raw=JSON.stringify({summary:"original",checks:"已检查原文件，未上线"});
  const v=send(raw).delivery;
  expect(v.version).toBe("V1");
  expect(v.files).toEqual(["result.txt"]);
  expect(()=>send(raw)).toThrow();
  expect(api.get(id).delivery.digest).toBe(v.digest);
  expect(api.run("history",{id}).filter(e=>e.action==="write")).toHaveLength(1);
  writeFileSync(join(root,"result.txt"),"changed");
  expect(()=>accept(api,id,"V1")).toThrow("变化");
});

test("a stopped batch keeps queued feedback and requires reconciliation before a fresh claim",()=>{
  const {api,create}=fixture(),id=create(),w=bind(api,id);
  api.run("run",{id});
  const job=api.run("claim",{id},w);
  const send=()=>submitWorkerReport(api,id,w,"bad","turn");
  expect(send).toThrow("1/3");
  api.run("feedback",{id,text:"保留这条新反馈"});
  expect(send).toThrow("2/3");
  expect(send).toThrow("3/3");
  expect(api.run("show",{id}).pending.map(j=>j.state)).toEqual(["check","queued"]);
  expect(api.run("claim",{id},w)).toBeNull();
  expect(()=>submitWorkerReport(api,id,w,'{"summary":"late","checks":"late"}',"turn")).toThrow();
  expect(reportFailures(api,id)).toHaveLength(3);
  api.run("exit",{id,clean:true},{...launch,token:w.token});
  const next=api.run("reconcile",{id,rev:api.get(id).rev,action:job.action,result:"cancel",evidence:"已核对原稿"});
  expect(next.phase).toBe("working");
  expect(next.pending.map(j=>j.state)).toEqual(["queued"]);
  expect(next.feedback[0].text).toBe("保留这条新反馈");
  expect(send).toThrow();
  expect(reportFailures(api,id)).toHaveLength(3);
});

test("manual chat stops without inventing an action and revocation cannot be overwritten",()=>{
  const {api,create}=fixture(),id=create(),w=bind(api,id);
  const send=()=>submitWorkerReport(api,id,w,"bad","manual");
  expect(send).toThrow("1/3");
  expect(send).toThrow("2/3");
  expect(send).toThrow("3/3");
  expect(api.run("show",{id})).toMatchObject({phase:"paused",pending:[]});
  api.run("run",{id});
  api.run("claim",{id},w);
  expect(send).toThrow("1/3");
  api.run("restrict",{id});
  const restricted=api.get(id);
  expect(send).toThrow();
  expect(api.get(id)).toEqual(restricted);
  expect(reportFailures(api,id)).toHaveLength(1);
});

test("an operator-supplied report survives clue review verbatim without bypassing the block or approval",()=>{
  const {api,create}=fixture(),id=create();
  const draft={summary:"完整正文\n"+"证据".repeat(2000),checks:"已验证代码，未运行浏览器",files:[],addressed:[]};
  const {attachments:[item]}=api.run("attachment.add",{id,name:"report.json",text:JSON.stringify(draft)});
  const w=bind(api,id);
  const {block}=api.run("block",{id,text:"需要字段格式"},w);
  api.run("clue",{id,block:block.id,text:"checks 是字符串"});
  api.run("claim",{id},w);
  const send=attachment=>submitWorkerReport(api,id,w,JSON.stringify({fromAttachment:attachment}),"turn");
  expect(()=>send(item.id)).toThrow("阻塞");
  expect(reportFailures(api,id)[0].raw).toBe(JSON.stringify(draft));
  expect(reportFailures(api,id)[0].error).toContain(item.id);
  api.run("unblock",{id,text:"字段已确认"},w);
  expect(()=>send("other")).toThrow("本单附件");
  const result=send(item.id);
  expect(result.phase).toBe("review");
  expect(result.delivery).toMatchObject({...draft,version:"V1"});
  expect(result.pending).toEqual([]);
  expect(reportFailures(api,id)).toHaveLength(2);
});

test("M3 local report after exit, feedback invalidation and exact version acceptance",()=>{
  const {root,api,create}=fixture(),id=create();
  const w=bind(api,id);
  api.run("exit",{id,clean:true},{...launch,token:w.token});
  writeFileSync(join(root,"review.md"),"v1");
  const v1=report(api,id,{files:["review.md"]}).delivery;
  expect(v1.version).toBe("V1");
  expect(()=>accept(api,id,"V1",w)).toThrow();
  expect(()=>accept(api,id,"V1",{kind:"external"})).toThrow();
  const f=api.run("feedback",{id,text:"请解释依据"}).feedback.at(-1);
  expect(()=>accept(api,id,"V1")).toThrow();
  expect(()=>report(api,id)).toThrow("addressed");
  const v2=report(api,id,{addressed:[f.id],files:["review.md"]}).delivery;
  expect(v2.digest).toBe(v1.digest);
  expect(()=>accept(api,id,"V1")).toThrow();
  expect(accept(api,id,v2.version).phase).toBe("accepted");
  expect(()=>accept(api,id,v2.version)).toThrow();
  expect(api.get(id).feedback[0].addressedBy).toBe("V2");
  expect(api.run("history",{id}).filter(e=>e.action==="report").map(e=>e.detail.version)).toEqual(["V1","V2"]);
});

test("M3 Worker finishes only its current turn, binds a controlled write even if omitted from report",()=>{
  const {root,api,create}=fixture(),id=create();
  const w=bind(api,id);
  api.run("grant",{id,path:"file.txt"});
  api.run("run",{id});
  api.run("claim",{id},w);
  api.run("write",{id,path:"file.txt",content:"one"},w);
  expect(()=>report(api,id)).toThrow();
  expect(()=>report(api,id,{},{...w,token:"old"})).toThrow();
  const f=api.run("feedback",{id,text:"补充验证"}).feedback.at(-1);
  expect(()=>report(api,id,{},w)).toThrow();
  const review=report(api,id,{addressed:[f.id]},w);
  expect(review.delivery.files).toContain("file.txt");
  expect(review.pending).toHaveLength(0);
  writeFileSync(join(root,"file.txt"),"two");
  expect(()=>accept(api,id,review.delivery.version)).toThrow("变化");
  expect(api.get(id).phase).toBe("paused");
  expect(api.get(id).delivery).toBeNull();
  const next=report(api,id).delivery;
  unlinkSync(join(root,"file.txt"));
  expect(()=>accept(api,id,next.version)).toThrow("无法核对");
  expect(api.get(id).delivery).toBeNull();
});

test("M3 waiting and uncertain work both block reporting",()=>{
  const {api,create}=fixture(),id=create();
  const w=bind(api,id);
  api.run("ask",{id,text:"选哪个？"},w);
  expect(()=>report(api,id,{},w)).toThrow("待答");
  api.run("answer",{id,question:api.get(id).question.id,text:"第一个"});
  api.run("claim",{id},w);
  api.run("turnEnd",{id},w);
  expect(api.get(id).phase).toBe("check");
  expect(()=>report(api,id)).toThrow();
});

test("M3 a separate connection records feedback after the acceptance snapshot",()=>{
  const {api,create}=fixture(),id=create();
  const v=report(api,id).delivery, other=openStore(api.home);
  let first=true;
  const competing={...api,get(key){
    const snapshot=api.get(key);
    if(first) {
      first=false;
      other.run("feedback",{id,text:"先返工再验收"});
    }
    return snapshot;
  }};
  try {
    expect(()=>deliver(competing,"accept",{id,version:v.version},local)).toThrow("变化");
    expect(api.get(id).delivery).toBeNull();
    expect(api.get(id).feedback.at(-1).text).toBe("先返工再验收");
  } finally {other.close();}
});

test("M3 another ticket occupying the same directory prevents acceptance",()=>{
  const {api,create}=fixture(),a=create(),b=create();
  const v=report(api,a).delivery;
  const w=bind(api,b);
  expect(()=>accept(api,a,v.version)).toThrow("重叠");
  api.run("exit",{id:b,clean:true},{...launch,token:w.token});
  expect(accept(api,a,v.version).phase).toBe("accepted");
});

test("M3 auto-readonly requires explicit investigation and no historical grant",()=>{
  const {api,create}=fixture();
  // Inject the effective preference here. M4 tests cover policy resolution.
  const effective=api.effective;
  api.effective=t=>({...effective(t),acceptance:"auto-readonly"});
  const ordinary=create();
  expect(report(api,ordinary).phase).toBe("review");
  const research=create({investigation:true});
  expect(report(api,research).phase).toBe("accepted");
  const edited=create({investigation:true});
  prepareTicket(api,edited);
  api.run("grant",{id:edited,path:"draft.txt"});
  api.run("restrict",{id:edited});
  expect(report(api,edited).phase).toBe("review");
});

test("M3 legacy binding retained, new Git plan isolated, changed evidence prevents acceptance",()=>{
  const {root,api,create}=fixture();
  const git=(...args)=>execFileSync("git",args,{cwd:root,windowsHide:true,
    env:{...process.env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:join(root,"no-global")}});
  git("init","-b","main");
  writeFileSync(join(root,"initial.txt"),"baseline");
  git("add","initial.txt");
  git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-m","initial");
  const legacy=create(),old=api.get(legacy);
  delete old.plan;
  delete old.workspace;
  api.save(old,"fixture-legacy");
  expect(prepareTicket(api,legacy).dir).toBe(root);
  const id=create({mode:"worktree",branchPrefix:"team/"});
  const t=prepareTicket(api,id);
  expect(t.dir).not.toBe(root);
  expect(prepareTicket(api,id).dirIdentity).toBe(t.dirIdentity);
  writeFileSync(join(t.dir,"draft.txt"),"first");
  expect(existsSync(join(root,"draft.txt"))).toBe(false);
  const v=report(api,id).delivery;
  expect(v.evidence.summary).toContain("draft.txt");
  writeFileSync(join(t.dir,"draft.txt"),"second");
  expect(()=>accept(api,id,v.version)).toThrow("变化");
},120_000);
