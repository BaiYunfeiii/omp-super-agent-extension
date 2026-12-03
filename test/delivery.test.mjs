import {afterEach, expect, test} from "bun:test";
import {execFileSync} from "node:child_process";
import {existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,unlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join} from "node:path";
import {openStore} from "../src/store.mjs";
import {local} from "../src/common.mjs";
import {deliver,prepareTicket} from "../src/delivery.mjs";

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
