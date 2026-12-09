import {expect,test} from "bun:test";
import {mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join} from "node:path";
import {validReadRoot,verifyCommand} from "../src/access.mjs";
import {directory,identity} from "../src/common.mjs";
import {openStore} from "../src/store.mjs";
import {workerReadPath} from "../src/workflow.mjs";

const project="example";
const router={kind:"local",actor:"router",source:"model"};

function withStore(check) {
  const temporary=realpathSync.native(tmpdir()),home=mkdtempSync(join(temporary,"osa-worker-access-"));
  const root=join(home,"project"), reference=join(home,"reference"),executable=join(home,"validate.exe");
  mkdirSync(root);
  mkdirSync(reference);
  writeFileSync(executable,"initial binary fixture");
  const store=openStore(join(home,"state"));
  try {
    store.run("project",{name:project,root});
    const permissions={write:"worktree",readRoots:[reference],commands:{verify:{executable,args:["", "two words"]}}};
    const configure=patch=>store.run("project.settings",{project,permissions:patch});
    const ticket=()=>store.run("create",{project,goal:"验证配置"});
    check({store,home,root,reference,executable,permissions,configure,ticket});
  } finally {
    store.close();
    if(dirname(home)===temporary && basename(home).startsWith("osa-worker-access-"))
      rmSync(home,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}

test("project widening is pinned only for new tickets or by explicit local adoption",()=>{
  withStore(({store,reference,executable,permissions,configure,ticket})=>{
    const old=ticket();
    store.db.query("UPDATE tickets SET data=json_remove(data,'$.accessSnapshot') WHERE id=?").run(old.id);
    store.run("grant",{id:old.id,path:"original.txt"});
    configure(permissions);
    const before=store.run("show",{id:old.id});
    expect(before.access).toEqual({write:"files",readRoots:[],commands:{}});
    expect(before.files).toEqual(["original.txt"]);
    const fresh=ticket();
    expect(fresh.access.write).toBe("worktree");
    expect(fresh.access.readRoots).toEqual([{path:directory(reference),identity:identity(reference)}]);
    expect(fresh.access.commands.verify).toMatchObject({executable:realpathSync.native(executable),identity:identity(executable),args:["","two words"]});
    expect(fresh.access.commands.verify.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(()=>store.run("access.adopt",{id:old.id},router)).toThrow();
    expect(store.run("access.adopt",{id:old.id}).access).toEqual(fresh.access);
    expect(store.run("projects",{},router)[0].settings).not.toHaveProperty("permissions");
    expect(()=>store.run("project.settings",{project,permissions:{write:"files"}},router)).toThrow();
    const change={scope:"project",project,patch:{writable:false}};
    const preview=store.run("policy.preview",change);
    store.run("policy.apply",{...change,expectedVersion:preview.version});
    expect(store.run("show",{id:fresh.id}).access).toEqual({
      write:"readonly",readRoots:fresh.access.readRoots,commands:{},
    });
  });
});

test("project narrowing stops affected work and cannot be undone by widening the project again",()=>{
  withStore(({store,home,root,permissions,configure,ticket})=>{
    configure(permissions);
    const {id}=ticket();
    store.run("grant",{id,path:"original.txt"});
    const launcher={kind:"launcher",pid:process.pid};
    const {token}=store.run("reserve",{id},launcher);
    const actor={kind:"worker",token,pid:process.pid,launcher:process.pid,sid:"sample",file:join(home,"history"),cwd:root};
    store.run("bind",{id},{...actor,kind:"launch-child"});
    store.run("run",{id});
    expect(store.run("claim",{id},actor)).not.toBeNull();
    const old=store.run("show",{id});
    expect(configure({write:"readonly",readRoots:[],commands:{}}).affected).toEqual([id]);
    const after=store.run("show",{id});
    expect(after.access).toEqual({write:"readonly",readRoots:[],commands:{}});
    expect(after.revision).toBe(old.revision+1);
    expect(after.files).toEqual([]);
    expect(after.phase).toBe("check");
    expect(after.pending[0].state).toBe("check");
    configure(permissions);
    expect(store.run("show",{id}).access).toEqual(after.access);
    expect(()=>store.run("access.adopt",{id})).toThrow();
  });
});

test("a recipe edit and directory replacement cannot reuse their original approval",()=>{
  withStore(({store,home,reference,executable,permissions,configure,ticket})=>{
    configure(permissions);
    const {id,access}=ticket();
    expect(verifyCommand(access.commands.verify)).toBe(realpathSync.native(executable));
    expect(validReadRoot(access.readRoots[0])).toBe(true);
    writeFileSync(executable,"edited binary fixture");
    expect(identity(executable)).toBe(access.commands.verify.identity);
    expect(()=>verifyCommand(access.commands.verify)).toThrow();
    renameSync(reference,join(home,"replaced"));
    mkdirSync(reference);
    expect(validReadRoot(access.readRoots[0])).toBe(false);
    configure(permissions);
    expect(store.run("show",{id}).access).toEqual({write:"worktree",readRoots:[],commands:{}});
    expect(store.run("access.adopt",{id}).access.readRoots).toHaveLength(1);
  });
});

test("invalid permission changes do not partially replace configured access",()=>{
  withStore(({store,permissions,configure,ticket})=>{
    configure(permissions);
    const before=ticket().access;
    expect(()=>configure({write:"readonly",readRoots:["./relative"]})).toThrow();
    expect(()=>configure({commands:{verify:{...permissions.commands.verify,mode:"shell"}}})).toThrow();
    expect(ticket().access).toEqual(before);
    store.run("project.settings",{project,permissions:null});
    expect(ticket().access).toEqual({write:"files",readRoots:[],commands:{}});
  });
});

test("worker reads only the approved roots and can read only its own attachment snapshots",()=>{
  withStore(({store,home,root,reference,configure,ticket})=>{
    const allowed=join(reference,"notes.txt"), outside=join(home,"outside.txt");
    writeFileSync(allowed,"original notes");
    writeFileSync(outside,"unshared notes");
    configure({readRoots:[reference]});
    const first=ticket(), second=ticket();
    const {attachments}=store.run("attachment.add",{id:first.id,path:allowed});
    const attachment=attachments[0].id;
    expect(attachments[0]).not.toHaveProperty("content");
    writeFileSync(allowed,"edited after attaching");
    expect(workerReadPath(first,allowed,first.access,store.home)).toBe(realpathSync.native(allowed));
    expect(()=>workerReadPath(first,outside,first.access,store.home)).toThrow("资料目录");
    expect(()=>workerReadPath(first,join(store.home,"osa.sqlite"),first.access,store.home)).toThrow("资料目录");

    const launcher={kind:"launcher",pid:process.pid};
    const {token}=store.run("reserve",{id:first.id},launcher);
    const actor={kind:"worker",token,pid:process.pid,launcher:process.pid,sid:"attachment",
      file:join(home,"history"),cwd:root};
    store.run("bind",{id:first.id},{...actor,kind:"launch-child"});
    expect(store.run("reference.read",{id:first.id,path:allowed},actor).content).toBe("edited after attaching");
    expect(store.run("reference.read",{id:first.id,path:reference},actor).entries)
      .toEqual([{name:"notes.txt",directory:false}]);
    expect(()=>store.run("reference.read",{id:first.id,path:outside},actor)).toThrow("资料目录");
    expect(store.run("attachment.read",{id:first.id,attachment},actor).content).toBe("original notes");
    expect(()=>store.run("attachment.read",{id:second.id,attachment},actor)).toThrow();
    store.run("attachment.remove",{id:first.id,attachment});
    expect(()=>store.run("attachment.read",{id:first.id,attachment},actor)).toThrow("找不到本单附件");
    configure({readRoots:[]});
    const tightened=store.run("show",{id:first.id});
    expect(()=>workerReadPath(tightened,allowed,tightened.access,store.home)).toThrow("资料目录");
  });
});
