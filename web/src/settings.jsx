import React, { useState } from "react";
import { api, pathId, useResource } from "./api.js";
import { Icon, Notice } from "./ui.jsx";

const sections = [
  ["permissions","项目权限"],["workspace","工作目录"],["dispatch","派工规则"],["notifications","通知"],
];
const writeModes = [["readonly","只读"],["files","按文件授权"],["worktree","本工单 worktree 可写"]];
const workModes = [
  ["auto","自动选择"],["worktree","本工单 worktree"],["current","当前工作目录"],
  ["readonly","只读工作区"],["research","调研目录"],
];
const splitModes = [["independent","可独立交付时拆单"],["together","保持为一个任务"]];
const wakeModes = [["manual","手动继续"],["explicit","明确决定后继续"]];
const proactiveModes = [["observe","仅观察"],["off","关闭"],["auto","自动"]];
const notifyModes = [["important","重要更新"],["blocked","仅需我处理"],["progress","包含进度"]];

function SelectField({id,label,value,onChange,options}) {
  return <div className="setting-field">
    <label htmlFor={id}>{label}</label>
    <div className="select-wrap">
      <select id={id} value={value} onChange={event=>onChange(event.target.value)}>
        {options.map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select>
      <Icon name="chevron" size={19}/>
    </div>
  </div>;
}

const keyed = value=>({key:crypto.randomUUID(),value});

function initialize(data,section) {
  if (section==="permissions") {
    const {write,readRoots,commands}=data.permissions;
    return {write,roots:readRoots.map(keyed),commands:Object.entries(commands).map(([name,command])=>({
      key:crypto.randomUUID(),name,executable:command.executable,args:command.args.map(keyed),
    }))};
  }
  if (section==="notifications") return data.personal;
  return data[section];
}

function payload(section,project,draft) {
  if (section==="notifications") return {scope:"personal",notify:draft.notify};
  if (section==="permissions") {
    const commands=Object.fromEntries(draft.commands.map(command=>[
      command.name.trim(),{executable:command.executable.trim(),args:command.args.map(arg=>arg.value)},
    ]));
    if (Object.keys(commands).length!==draft.commands.length) throw new Error("验证命令的名称不能重复");
    const permissions={write:draft.write,readRoots:draft.roots.map(root=>root.value.trim()),commands};
    return {scope:"project",project,permissions};
  }
  if (section==="workspace") {
    const {mode,base,branchPrefix,guide}=draft;
    return {scope:"project",project,workspace:{
      mode,base:base?.trim() || null,branchPrefix:branchPrefix?.trim() || null,guide:guide?.trim() || null,
    }};
  }
  return {scope:"project",project,dispatch:draft};
}

function PermissionFields({draft,change}) {
  function editRoot(key,value) {
    change("roots",draft.roots.map(root=>root.key===key?{...root,value}:root));
  }
  function editCommand(key,patch) {
    change("commands",draft.commands.map(command=>command.key===key?{...command,...patch}:command));
  }
  return <>
    <section className="settings-section">
      <SelectField id="write-scope" label="写入范围" value={draft.write} options={writeModes}
        onChange={value=>change("write",value)}/>
    </section>
    <section className="settings-section">
      <h2>只读资料目录</h2>
      {draft.roots.map((root,i)=><div className="root-row" key={root.key}>
        <div className="path-field"><Icon name="folder" size={21}/>
          <input value={root.value} aria-label={"资料目录 "+(i+1)} required
            placeholder="E:\\reference\\music" onChange={event=>editRoot(root.key,event.target.value)}/>
        </div>
        <button type="button" className="button" aria-label={"移除资料目录 "+(i+1)}
          onClick={()=>change("roots",draft.roots.filter(item=>item.key!==root.key))}>移除</button>
      </div>)}
      <div className="setting-row-actions">
        <button type="button" className="button" onClick={()=>change("roots",[...draft.roots,keyed("")])}>添加目录</button>
      </div>
    </section>
    <section className="settings-section">
      <h2>验证命令</h2>
      {draft.commands.length>0 && <div className="command-table" aria-label="验证命令">
        <div className="command-table-header"><span>名称</span><span>程序与参数</span></div>
        {draft.commands.map((command,i)=><details key={command.key} open={command.open}>
          <summary>
            <span className="command-name">{command.name || "新命令"}</span>
            <span className="command-summary"><code>{[command.executable,...command.args.map(arg=>arg.value)].filter(Boolean).join(" ")}</code>
              <Icon name="chevron" size={18}/></span>
          </summary>
          <div className="command-editor">
            <div className="setting-input">
              <label htmlFor={"command-name-"+i}>命令名称</label>
              <input id={"command-name-"+i} value={command.name} required maxLength="64"
                onChange={event=>editCommand(command.key,{name:event.target.value})}/>
            </div>
            <div className="setting-input">
              <label htmlFor={"command-exe-"+i}>程序绝对路径</label>
              <input id={"command-exe-"+i} value={command.executable} className="monospace" required
                onChange={event=>editCommand(command.key,{executable:event.target.value})}/>
            </div>
            <div className="command-args">
              {command.args.map((arg,j)=><div className="command-argument" key={arg.key}>
                <input value={arg.value} aria-label={"命令 "+(i+1)+" 参数 "+(j+1)} className="monospace"
                  onChange={event=>editCommand(command.key,{args:command.args.map(item=>
                    item.key===arg.key?{...item,value:event.target.value}:item)})}/>
                <button type="button" className="button" aria-label={"移除命令 "+(i+1)+" 参数 "+(j+1)}
                  onClick={()=>editCommand(command.key,{args:command.args.filter(item=>item.key!==arg.key)})}>移除</button>
              </div>)}
            </div>
            <div className="setting-row-actions">
              <button type="button" className="button" onClick={()=>editCommand(command.key,{args:[...command.args,keyed("")]})}>添加参数</button>
              <button type="button" className="button" onClick={()=>change("commands",draft.commands.filter(item=>item.key!==command.key))}>
                移除此命令
              </button>
            </div>
          </div>
        </details>)}
      </div>}
      <div className="setting-row-actions">
        <button type="button" className="button" onClick={()=>change("commands",[
          ...draft.commands,{key:crypto.randomUUID(),name:"",executable:"",args:[],open:true},
        ])}>添加命令</button>
      </div>
    </section>
  </>;
}

function WorkspaceFields({draft,change}) {
  return <>
    <section className="settings-section">
      <SelectField id="workspace-mode" label="工作目录策略" value={draft.mode} options={workModes}
        onChange={value=>change("mode",value)}/>
    </section>
    <section className="settings-section stack">
      <div className="setting-input">
        <label htmlFor="workspace-base">Git 基线</label>
        <input id="workspace-base" className="monospace" value={draft.base || ""}
          onChange={event=>change("base",event.target.value)} placeholder="使用项目默认基线"/>
      </div>
      <div className="setting-input">
        <label htmlFor="workspace-prefix">分支前缀</label>
        <input id="workspace-prefix" className="monospace" value={draft.branchPrefix || ""}
          onChange={event=>change("branchPrefix",event.target.value)} placeholder="使用默认前缀"/>
      </div>
      <div className="setting-input">
        <label htmlFor="workspace-guide">项目工作约定</label>
        <textarea id="workspace-guide" value={draft.guide || ""} rows="4" maxLength="16000"
          onChange={event=>change("guide",event.target.value)}/>
      </div>
    </section>
  </>;
}

function DispatchFields({draft,change}) {
  return <section className="settings-section stack">
    <SelectField id="dispatch-split" label="拆单规则" value={draft.split} options={splitModes}
      onChange={value=>change("split",value)}/>
    <SelectField id="dispatch-wake" label="继续方式" value={draft.wake} options={wakeModes}
      onChange={value=>change("wake",value)}/>
    <SelectField id="dispatch-proactive" label="主动接单" value={draft.proactive} options={proactiveModes}
      onChange={value=>change("proactive",value)}/>
  </section>;
}

function SettingsForm({section,initial}) {
  const [draft,setDraft]=useState(()=>initialize(initial,section));
  const scope=section==="notifications"?"personal":"project";
  const [version,setVersion]=useState(initial.versions?.[scope]);
  const [error,setError]=useState(null);
  const [saved,setSaved]=useState(null);
  const [busy,setBusy]=useState(false);
  function change(key,value) {
    setDraft(current=>({...current,[key]:value}));
    setSaved(null);
  }
  async function save(event) {
    event.preventDefault();
    setError(null);
    setSaved(null);
    setBusy(true);
    try {
      const result=await api("/api/settings",{body:{...payload(section,initial.project,draft),expectedVersion:version}});
      setDraft(initialize(result,section));
      setVersion(result.versions?.[scope]);
      setSaved(result.affected?.length?"已保存 · 影响工单 "+result.affected.join("、"):"已保存");
    } catch(failure) {setError(failure);}
    finally {setBusy(false);}
  }
  async function reload() {
    setBusy(true);
    try {
      const query=initial.project?"?project="+pathId(initial.project):"";
      const latest=await api("/api/settings"+query);
      setDraft(initialize(latest,section));
      setVersion(latest.versions?.[scope]);
      setError(null);
      setSaved(null);
    } catch (failure) {setError(failure);}
    finally {setBusy(false);}
  }
  const name=sections.find(([id])=>id===section)[1];
  return <form onSubmit={save}>
    <fieldset disabled={busy}>
      {section==="permissions" && <PermissionFields draft={draft} change={change}/>}
      {section==="workspace" && <WorkspaceFields draft={draft} change={change}/>}
      {section==="dispatch" && <DispatchFields draft={draft} change={change}/>}
      {section==="notifications" && <section className="settings-section">
        <SelectField id="personal-notify" label="通知范围" value={draft.notify} options={notifyModes}
          onChange={value=>change("notify",value)}/>
      </section>}
    </fieldset>
    <Notice error={error}>{saved}</Notice>
    <footer className="settings-footer">
      {section==="permissions" && <span>新增授权用于新工单，旧工单可手动采用</span>}
      {error && <button type="button" className="button" onClick={reload} disabled={busy}>载入当前设置</button>}
      <button type="submit" className="button primary" disabled={busy}>{busy?"正在保存…":"保存"+name}</button>
    </footer>
  </form>;
}

function RegisterProject({onRegistered}) {
  const [name,setName]=useState("");
  const [root,setRoot]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(null);
  async function register(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const project=await api("/api/projects",{body:{name:name.trim(),root:root.trim()}});
      setName("");
      setRoot("");
      onRegistered(project);
    } catch (failure) {setError(failure);}
    finally {setBusy(false);}
  }
  return <details className="register-project">
    <summary className="button"><Icon name="plus" size={16}/>登记项目</summary>
    <form onSubmit={register}>
      <fieldset disabled={busy} className="stack">
        <div className="setting-input"><label htmlFor="new-project-name">项目名称</label>
          <input id="new-project-name" value={name} required onChange={event=>setName(event.target.value)} />
        </div>
        <div className="setting-input"><label htmlFor="new-project-root">本机绝对目录</label>
          <input id="new-project-root" value={root} required className="monospace" onChange={event=>setRoot(event.target.value)} />
        </div>
        <Notice error={error}/>
        <div className="setting-row-actions"><button className="button primary" type="submit">保存项目</button></div>
      </fieldset>
    </form>
  </details>;
}

export function Settings({section,project,onNavigate,onProjectsChange}) {
  const selected=sections.some(([id])=>id===section)?section:"permissions";
  const query=new URLSearchParams({section:selected});
  if(project) query.set("project",project);
  const response=useResource("/api/settings?"+query);
  const data=response.data;
  const activeProject=data?.project || project;
  const title=sections.find(([id])=>id===selected)[1];
  return <main className="settings-layout">
    <aside className="settings-sidebar">
      <h2>设置</h2>
      <nav aria-label="设置">
        <h3>项目 <Icon name="chevron" size={18}/></h3>
        {sections.slice(0,3).map(([id,label])=><button type="button" key={id}
          aria-current={selected===id?"page":undefined} onClick={()=>onNavigate(id,activeProject)}>{label}</button>)}
        <h3>个人 <Icon name="chevron" size={18}/></h3>
        <button type="button" aria-current={selected==="notifications"?"page":undefined}
          onClick={()=>onNavigate("notifications",activeProject)}>通知</button>
      </nav>
    </aside>
    <div className="settings-main">
      <h1>{title}</h1>
      <Notice error={response.error}/>
      {response.loading && <p role="status">正在读取设置…</p>}
      {data && selected!=="notifications" && <div className="settings-project">
        <label htmlFor="settings-project">项目</label>
        <div className="select-wrap">
          <select id="settings-project" value={data.project || ""}
            onChange={event=>onNavigate(selected,event.target.value)}>
            {!data.projects.length && <option value="">暂无项目</option>}
            {data.projects.map(item=><option key={item.name} value={item.name}>{item.name}</option>)}
          </select>
          <Icon name="chevron" size={19}/>
        </div>
        {selected==="workspace" && data.project && <span className="project-directory" title={data.projects.find(item=>item.name===data.project)?.root}>
          {data.projects.find(item=>item.name===data.project)?.root}
        </span>}
      </div>}
      {data && selected==="workspace" && <RegisterProject onRegistered={item=>{
        onNavigate("workspace",item.name);
        response.reload();
        onProjectsChange();
      }}/>}
      {data && (data.project || selected==="notifications"
        ? <SettingsForm key={selected+":"+data.project} section={selected} initial={data}/>
        : <p className="empty-detail">登记项目后可以管理项目设置。</p>)}
    </div>
  </main>;
}
