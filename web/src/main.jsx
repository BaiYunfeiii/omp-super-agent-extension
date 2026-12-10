import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, pathId, useResource } from "./api.js";
import { Dialog, Icon, Notice } from "./ui.jsx";
import { Settings } from "./settings.jsx";
import { TicketDetail } from "./ticket-detail.jsx";
import { AgentPage } from "./agent-page.jsx";
import "./styles.css";
import "./agents.css";

const lanes = [
  ["queue","排队"],["running","执行中"],["attention","待我处理"],["done","已完成"],
];
const ticketStatuses = {
  open:"待派工",working:"执行中",waiting:"待答",review:"待验收",
  check:"需核对",paused:"已暂停",accepted:"已验收",stopped:"已停止",
};
const dispatchStatuses = {queued:"排队受理",routing:"Router 正在受理",failed:"派工未完成",
  check:"需要核对",clarify:"待澄清",answered:"已答复"};

function ticketLabel(ticket) {
  if (ticket.presence==="unknown") return "占用需核对";
  return ticket.label || ticketStatuses[ticket.phase];
}

function readRoute() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  return {
    ticket:fragment.get("ticket"),
    section:fragment.get("settings"),
    project:fragment.get("project"),
    page:["router","worker","sessions"].includes(fragment.get("page")) ? fragment.get("page") : null,
    session:fragment.get("session"),
  };
}

function routeTo({ticket,section,project,page,session} = {}) {
  const fragment = new URLSearchParams();
  if (ticket) fragment.set("ticket",ticket);
  if (section) fragment.set("settings",section);
  if (project && section) fragment.set("project",project);
  if (page) fragment.set("page",page);
  if (page && session) fragment.set("session",session);
  location.hash = fragment.toString();
}

function useLogin() {
  const [login,setLogin] = useState({loading:true});
  useEffect(() => {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const token = fragment.get("token");
    if (!token) {
      setLogin({loading:false});
      return;
    }
    fragment.delete("token");
    const next = fragment.toString();
    history.replaceState(null,"",location.pathname+location.search+(next?"#"+next:""));
    api("/api/login",{body:{token}}).then(
      ()=>setLogin({loading:false}),
      error=>setLogin({loading:false,error}),
    );
  },[]);
  return login;
}

function useAttention(tickets) {
  const previous = useRef(null);
  const [notices,setNotices] = useState([]);
  useEffect(() => {
    if (!tickets) return;
    const before = previous.current;
    previous.current = new Map(tickets.map(ticket=>[ticket.id,ticket.column]));
    if (!before) return;
    const moved = tickets.filter(ticket=>ticket.column==="attention" &&
      before.has(ticket.id) && before.get(ticket.id)!=="attention");
    if (!moved.length) return;
    setNotices(current=>[...current.filter(item=>!moved.some(ticket=>ticket.id===item.id)),...moved]);
  },[tickets]);
  return {notices,dismiss:id=>setNotices(current=>current.filter(item=>item.id!==id))};
}

function Header({current,onNew}) {
  return <header className="topbar">
    <a href="#" className="brand" title="Super Agent · 统一协调多个独立工作的 Agent">
      <Icon name="agents" size={27}/>Agent 工作台
    </a>
    <nav className="primary-nav" aria-label="主导航">
      {[[null,"看板"],["router","Router"],["worker","Worker"],["sessions","会话管理"],["settings","设置"]].map(([page,label])=>
        <button type="button" key={label} onClick={()=>routeTo(page==="settings"?{section:"permissions"}:{page})}
          aria-current={current===page?"page":undefined}>{label}</button>)}
    </nav>
    {current!=="settings" && <div className="top-actions">
      <button className="button primary new-ticket" onClick={onNew}>新建并派工</button>
    </div>}
  </header>;
}

function Card({ticket,onSelect}) {
  const badge = ["attention","done","stopped"].includes(ticket.column) || ticket.phase==="open";
  const progress = ticket.progress || ticket.checkpoint || ticket.reason ||
    (ticket.column==="queue" && ticket.phase!=="open" ? "等待 Worker" : "");
  return <button className={"ticket-card"+(ticket.phase==="review"?" review-card":"")} onClick={onSelect}>
    <span className="card-heading"><span className="ticket-id">{ticket.id}</span>
      <span className="card-divider"/><span>{ticket.goal}</span></span>
    {badge && <span className={"badge "+(ticket.phase==="review"?"amber":ticket.phase==="accepted"?"teal":"neutral")}>
      {ticketLabel(ticket)}
    </span>}
    {(progress || ticket.phase==="review") && <span className="card-content">
      {progress && <span className="card-progress">{progress}</span>}
      {ticket.phase==="review" && <span className="small-button">查看交付</span>}
    </span>}
  </button>;
}

function ProjectSelect({projects,selected,onChange,includeAll=false,id}) {
  return <div className="select-wrap">
    <select id={id} aria-label="项目" value={selected} onChange={event=>onChange(event.target.value)}>
      {includeAll && <option value="">全部项目</option>}
      {!includeAll && !projects.length && <option value="">暂无项目</option>}
      {projects.map(project=><option value={project.name} key={project.name}>{project.name}</option>)}
    </select>
    <Icon name="chevron" size={19}/>
  </div>;
}

function Board({board,project,onProject,filter,onFilter,onSelect}) {
  const columns = filter==="stopped" ? [["stopped","已停止"]] :
    filter==="all" ? lanes : lanes.filter(([id])=>id===filter);
  const tickets = board.tickets.filter(ticket=>!project || ticket.project===project);
  const pending = (board.submissions || []).filter(item=>!project || item.project===project)
    .filter(item=>["queued","routing","failed","check","clarify"].includes(item.status) || item.error);
  return <main className="board-shell">
    <div className="board-toolbar">
      <h1>工单看板</h1>
      <ProjectSelect projects={board.projects} selected={project} onChange={onProject} includeAll />
      <details className="filter-menu">
        <summary className="button"><Icon name="filter" size={18}/>筛选{filter!=="all" && <span className="filter-active"/>}</summary>
        <div className="filter-options" role="group" aria-label="筛选状态">
          {[["all","所有活跃状态"],...lanes,["stopped","已停止"]].map(([id,label])=>
            <label key={id}><input type="radio" name="board-filter" checked={filter===id}
              onChange={()=>onFilter(id)}/>{label}</label>)}
        </div>
      </details>
    </div>
    {pending.length>0 && <section className="submissions" aria-label="Router 受理情况">
      {pending.map(item=><div key={item.requestId || item.id} className={item.status==="failed"?"submission failed":"submission"}>
        <strong>{dispatchStatuses[item.status] || "派工提醒"}</strong>
        <span title={item.request}>{item.request}</span>
        {item.error && <span>{item.error}</span>}
        {item.routerId && <button className="text-button" onClick={()=>routeTo({page:"router",session:item.routerId})}>
          查看 {item.routerId}
        </button>}
      </div>)}
    </section>}
    <div className="board" data-columns={columns.length}>
      {columns.map(([id,label])=>{
        const cards=tickets.filter(ticket=>ticket.column===id);
        return <section key={id} className={"lane lane-"+id} aria-labelledby={"lane-"+id}>
          <header><h2 id={"lane-"+id}>{label}</h2><span className="lane-count">{cards.length}</span></header>
          <div className="lane-cards">
            {cards.map(ticket=><Card key={ticket.id} ticket={ticket} onSelect={()=>onSelect(ticket.id)} />)}
            {!cards.length && <p className="empty-lane">暂无工单</p>}
          </div>
        </section>;
      })}
    </div>
  </main>;
}

const dispatchRetryKey="osa-pending-dispatch";
function readPendingDispatch() {
  try {
    const value=JSON.parse(sessionStorage.getItem(dispatchRetryKey) || "null");
    if(typeof value?.requestId==="string" && typeof value.project==="string" && typeof value.request==="string") return value;
  } catch { /* During restricted browser sessions retries can still use the open form. */ }
  return null;
}
function rememberDispatch(value) {
  try {
    if(value) sessionStorage.setItem(dispatchRetryKey,JSON.stringify(value));
    else sessionStorage.removeItem(dispatchRetryKey);
  } catch { /* The open form also holds the request ID in memory. */ }
}

function DispatchDialog({projects,project,onClose,onQueued,onSelect}) {
  const [recovered] = useState(readPendingDispatch);
  const [draft,setDraft] = useState(()=>recovered || {project:project || projects[0]?.name || "",request:""});
  const [receipt,setReceipt] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(null);
  const attempt = useRef(recovered);
  const latest = useResource(receipt ? "/api/dispatch/"+pathId(receipt.requestId || receipt.id) : null,{interval:1200});
  const dispatch = latest.data || receipt;
  const tickets = dispatch?.ids || dispatch?.ticketIds || [];
  function change(key,value) {
    setDraft(current=>({...current,[key]:value}));
  }
  async function submit(event) {
    event.preventDefault();
    if (busy || receipt) return;
    if (!attempt.current) attempt.current={...draft,request:draft.request.trim(),requestId:crypto.randomUUID()};
    if (!attempt.current.request) {
      attempt.current=null;
      setError(new Error("请填写交办内容"));
      return;
    }
    setBusy(true);
    setError(null);
    rememberDispatch(attempt.current);
    try {
      const result=await api("/api/dispatch",{body:attempt.current});
      rememberDispatch(null);
      setReceipt(result);
      onQueued();
    } catch (failure) {setError(failure);}
    finally {setBusy(false);}
  }
  return <Dialog title="新建并派工" titleId="dispatch-title" onClose={onClose}>
    {!receipt ? <form className="dispatch-form" onSubmit={submit}>
      <p className="empty-detail">交给主 Router 按顺序处理。需要先讨论时，可以在 Router 页面打开会话。</p>
      {!projects.length && <Notice>请先在 <a href="#settings=workspace" onClick={onClose}>设置 → 工作目录</a> 登记一个项目。</Notice>}
      <label htmlFor="dispatch-project">项目</label>
      <fieldset disabled={busy || !!attempt.current}>
        <ProjectSelect id="dispatch-project" projects={projects} selected={draft.project}
          onChange={value=>change("project",value)}/>
        <label htmlFor="dispatch-request">目标和验收条件</label>
        <textarea id="dispatch-request" value={draft.request} onChange={event=>change("request",event.target.value)}
          placeholder="例如，调查现有导出模块的兼容性，并给出可复现的验证步骤" rows="6" required maxLength="16000"/>
      </fieldset>
      <Notice error={error}/>
      <footer className="dialog-actions">
        <button type="button" className="button" onClick={onClose}>取消</button>
        {attempt.current && <button type="button" className="button" disabled={busy} onClick={()=>{
          rememberDispatch(null);
          attempt.current=null;
          setDraft({project:project || projects[0]?.name || "",request:""});
          setError(null);
        }}>放弃本次重试</button>}
        <button type="submit" className="button primary" disabled={busy || !draft.project || !draft.request.trim()}>
          {busy?"正在提交…":attempt.current?"重试提交":"提交并派工"}
        </button>
      </footer>
    </form> : <section className="dispatch-receipt">
      {(dispatch.error || dispatch.status==="failed") && <Notice error={dispatch.error || "Router 未完成受理"}/>}
      {dispatch.status!=="failed" && <p role="status">{tickets.length ? "Router 已派工" : dispatchStatuses[dispatch.status] || "已提交"}</p>}
      {tickets.length>0 && <div className="dispatch-tickets">
        {tickets.map(value=>{
          const id=typeof value==="string"?value:value.id;
          return <button className="button" type="button" key={id} onClick={()=>{onClose();onSelect(id);}}>{id}</button>;
        })}
      </div>}
      <Notice error={latest.error}/>
      {dispatch.routerId && <button className="text-button" onClick={()=>{
        onClose();routeTo({page:"router",session:dispatch.routerId});
      }}>查看 {dispatch.routerId} 的请求队列</button>}
      <footer className="dialog-actions"><button type="button" className="button primary" onClick={onClose}>回到看板</button></footer>
    </section>}
  </Dialog>;
}

function App() {
  const [route,setRoute] = useState(readRoute);
  const [selectedProject,setProject] = useState(null);
  const [filter,setFilter] = useState("all");
  const [newTicket,setNewTicket] = useState(false);
  const login=useLogin();
  const feed=useResource(login.loading || login.error ? null : "/api/board",{interval:1800});
  const board=feed.data;
  const attention=useAttention(board?.tickets);
  const project=selectedProject ?? (board?.projects.length===1 ? board.projects[0].name:"");
  useEffect(()=>{
    const update=()=>setRoute(readRoute());
    window.addEventListener("hashchange",update);
    return ()=>window.removeEventListener("hashchange",update);
  },[]);
  const openTicket=id=>routeTo({page:route.page,session:route.session,ticket:id});
  const authError=login.error || (feed.error?.status===401 ? feed.error:null);
  return <>
    <Header current={route.section?"settings":route.page} onNew={()=>setNewTicket(true)}/>
    {login.loading ? <main className="connection-page"><h1>Agent 工作台</h1><p role="status">正在连接本机工作台…</p></main> :
    authError ? <main className="connection-page">
      <h1>请重新打开工作台</h1><p>使用本机启动器提供的链接登录。</p><Notice error={authError}/>
    </main> : <>
      {feed.error && <div className="page-notice"><Notice error={feed.error}/></div>}
      {route.section ? <Settings section={route.section} project={route.project || project}
        onNavigate={(section,project)=>routeTo({section,project})} onProjectsChange={feed.reload}/> :
        route.page ? <AgentPage key={route.page} page={route.page} selected={route.session}
          board={board} navigate={routeTo} onTicket={openTicket} onChange={feed.reload}/> :
        board ? <Board board={board} project={project} onProject={setProject} filter={filter}
          onFilter={setFilter} onSelect={openTicket}/> :
          <main className="connection-page"><h1>工单看板</h1><p role="status">正在读取工单…</p></main>}
      {route.ticket && <TicketDetail key={route.ticket} id={route.ticket} onClose={()=>openTicket(null)}
        onWorker={()=>routeTo({page:"worker",session:route.ticket})}
        onBoardChange={feed.reload} onProjectSettings={project=>routeTo({section:"permissions",project})}/>}
      {newTicket && <DispatchDialog projects={board?.projects || []} project={project}
        onClose={()=>setNewTicket(false)} onQueued={feed.reload} onSelect={openTicket}/>}
      {!route.section && <aside className="attention-notices" aria-live="polite">
        {attention.notices.map(ticket=><div className="attention-toast" key={ticket.id}>
          <button type="button" onClick={()=>{attention.dismiss(ticket.id);openTicket(ticket.id);}}>
            <strong>{ticket.id} · {ticketLabel(ticket)}</strong>
            <span>{ticket.goal}</span>
          </button>
          <button type="button" className="icon-button" aria-label={"关闭 "+ticket.id+" 的提醒"}
            onClick={()=>attention.dismiss(ticket.id)}><Icon name="close" size={17}/></button>
        </div>)}
      </aside>}
    </>}
  </>;
}

createRoot(document.getElementById("root")).render(<App/>);
