import React,{lazy,Suspense,useEffect,useState} from "react";
import {api,pathId,useResource} from "./api.js";
import {workerTerminal} from "./worker-terminal.js";
import {DateLabel,Dialog,Icon,Notice,SafeMarkdown} from "./ui.jsx";

const Terminal=lazy(()=>import("./ticket-terminal.jsx"));
const titles={router:"Router",worker:"Worker",sessions:"会话管理"};
const presence={online:"在线",offline:"离线",starting:"启动中",stopping:"停止中",unknown:"占用待核对"};
const phases={open:"待派工",working:"执行中",waiting:"待答复",review:"待验收",paused:"已暂停",
  check:"待核对",accepted:"已验收",stopped:"已停止"};
const modes={pty:"网页托管",native:"本机终端",rpc:"后台 RPC"};
const receipts={queued:"排队中",routing:"处理中",dispatched:"已派工",failed:"未完成",clarify:"待澄清",answered:"已答复",check:"待核对"};
const runStates={...presence,running:"运行中",ended:"已退出",exited:"已退出",failed:"失败",
  released:"已释放",interrupted:"已中断",finished:"已结束",closed:"已关闭",historical:"历史记录"};
const writes={readonly:"只读",files:"指定文件",worktree:"工单工作区"};
const labels={rename:"重命名",exit:"退出进程",restart:"重新启动",release:"核对并释放占用",makeMain:"设为主 Router"};
const confirmations={rename:"保存名称",exit:"确认退出",restart:"确认重启",release:"确认释放",makeMain:"确认设为主 Router"};
const descriptions={
  makeMain:"新的网页交办和跟随主 Router 的外部来源会使用这个会话。已排队的网页请求仍交给原来的 Router。",
  exit:"仅退出当前空闲进程，保留历史和关联工单。已派出的其他 Worker 会继续运行。",
  restart:"等待当前空闲进程退出后，用原会话启动托管终端。启动后请重新打开网页终端。",
  release:"先确认原进程、子任务和其他写入程序均已退出。释放占用不会重做结果不明的动作。",
};
function Presence({value}) {
  const tone=value==="online"?"teal":value==="offline"?"neutral":"amber";
  return <span className={"badge presence "+tone}>{presence[value] || value}</span>;
}
function workLabel(s) {
  if(s.role==="router") return s.phase==="working"?"协调中":s.phase==="idle"?"空闲":"Router";
  if(s.phase!=="working") return phases[s.phase] || s.phase;
  if(matches(s,"queued")) return "排队";
  if(s.presence==="online") return s.busy?"执行中":"空闲";
  return "待继续";
}
function ProjectOptions({projects}) {
  return <><option value="">全部项目</option>{projects.map(p=><option key={p.name}>{p.name}</option>)}</>;
}

function NewRouter({projects,project,onClose,onCreated}) {
  const [busy,setBusy]=useState(false), [error,setError]=useState(null);
  async function submit(e) {
    e.preventDefault();
    if(busy) return;
    const fields=new FormData(e.currentTarget);
    setBusy(true);
    try {
      const {id}=await api("/api/routers",{body:{name:fields.get("name").trim(),project:fields.get("project")}});
      onCreated(id);
    } catch(e) {setError(e);setBusy(false);}
  }
  return <Dialog title="新建 Router" titleId="router-title" onClose={()=>{if(!busy) onClose();}}>
    <form className="dispatch-form" onSubmit={submit}>
      <label htmlFor="router-name">会话名称</label>
      <input id="router-name" name="name" maxLength={80} required placeholder="例如，产品规划"/>
      <label htmlFor="router-project">项目范围</label>
      <select id="router-project" name="project" defaultValue={project}><ProjectOptions projects={projects}/></select>
      <p className="empty-detail">日常协调可直接使用主 Router。需要单独保留讨论或限定项目时，再新建会话。</p>
      <Notice error={error}/>
      <footer className="dialog-actions"><button type="button" className="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="button primary" disabled={busy}>创建并打开</button></footer>
    </form>
  </Dialog>;
}

function ConfirmAction({request,busy,error,onClose,onSubmit}) {
  const {action,session:s}=request;
  return <Dialog title={labels[action]+" · "+s.id} titleId="session-action" onClose={()=>{if(!busy) onClose();}}>
    <form className="dispatch-form" onSubmit={e=>{
      e.preventDefault();
      const value=new FormData(e.currentTarget).get("value")?.trim();
      onSubmit(s,action,action==="rename"?{name:value}:action==="release"?{evidence:value}:{});
    }}>
      {descriptions[action] && <p>{descriptions[action]}</p>}
      {s.pid && action!=="rename" && <p>{s.name} · PID {s.pid}</p>}
      {action==="rename" && <><label htmlFor="session-name">会话名称</label>
        <input id="session-name" name="value" defaultValue={s.name} required maxLength={80}/></>}
      {action==="release" && <><label htmlFor="session-evidence">核对依据</label>
        <textarea id="session-evidence" name="value" rows={3} required/></>}
      <Notice error={error}/>
      <footer className="dialog-actions"><button type="button" className="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="button primary" disabled={busy}>{confirmations[action]}</button></footer>
    </form>
  </Dialog>;
}

function SourceRoute({item,routers,onChange}) {
  const [draft,setDraft]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(null);
  const current=item.routerId || "",value=draft ?? current;
  const eligible=routers.filter(r=>(!r.archived || current===r.id) && (!r.project || r.project===item.project));
  async function save(event) {
    event.preventDefault();
    setBusy(true);setError(null);
    try {
      await api("/api/router-sources",{body:{source:item.source,routerId:value}});
      onChange();
    } catch(e) {setError(e);}
    finally {setBusy(false);}
  }
  return <form className="source-route" onSubmit={save}>
    <strong>{item.source} · {item.project}</strong>
    <div className="agent-actions">
      <select aria-label={item.source+" 的处理方式"} value={value} disabled={busy} onChange={e=>setDraft(e.target.value)}>
        <option value="">跟随主 Router</option>
        {eligible.map(r=><option key={r.id} value={r.id}>固定到 {r.name} · {r.id}</option>)}
        <option value="direct">直接建单</option>
      </select>
      <button className="button" disabled={busy || value===current}>保存</button>
    </div>
    <Notice error={error}/>
  </form>;
}

function Sources({routers,onClose}) {
  const feed=useResource("/api/router-sources");
  return <Dialog title="外部来源" titleId="router-sources" onClose={onClose}>
    <p>为已登记的 Listener 来源选择处理新请求的方式。已关联工单的答复、暂停和撤权仍直接送达。</p>
    <p>更改来源路由会撤销该来源尚未完成的协调请求。需要继续处理时，请核对后重新投递。</p>
    <Notice error={feed.error}/>
    {feed.loading && <p role="status">正在读取来源…</p>}
    {feed.data?.sources.length===0 && <p className="empty-detail">暂无来源。请先用 listener.register 登记来源、项目和允许的操作者。</p>}
    {feed.data?.sources.map(item=><SourceRoute key={item.source+"-"+item.routerId} item={item} routers={routers} onChange={feed.reload}/>)}
    <footer className="dialog-actions"><button className="button" onClick={onClose}>完成</button></footer>
  </Dialog>;
}

function DispatchHistory({items,onTicket,onChange}) {
  const [retry,setRetry]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(null);
  async function submit() {
    setBusy(true);setError(null);
    try {
      await api("/api/dispatch/"+pathId(retry.requestId)+"/retry",{body:{}});
      setRetry(null);onChange();
    } catch(e) {setError(e);}
    finally {setBusy(false);}
  }
  return <section className="agent-panel dispatch-history" aria-label="请求队列">
    <h3>请求队列与记录 <span>{items.length}</span></h3>
    {!items.length && <p className="empty-detail">这个 Router 收到的网页和外部请求会显示在这里。</p>}
    {items.map(r=><article key={r.requestId}>
      <div className="section-heading"><strong>{r.project} · {r.source || "网页"} · {receipts[r.status] || r.status}</strong>
        <small>{!r.routerId && "历史快速派工 · "}{r.pid && "PID "+r.pid+" · "}<DateLabel date={r.started || r.created}/></small></div>
      <p>{r.request}</p><Notice error={r.error}/>
      {r.reply && <div className="router-reply"><strong>Router 回复</strong><SafeMarkdown>{r.reply}</SafeMarkdown></div>}
      {r.ids?.map(id=><button key={id} className="text-button" onClick={()=>onTicket(id)}>{id}</button>)}
      {!r.source && r.routerId && ["failed","check"].includes(r.status) &&
        <button className="button" onClick={()=>{setError(null);setRetry(r);}}>核对后重试</button>}
    </article>)}
    {retry && <Dialog title="重新提交请求" titleId="router-retry" onClose={()=>{if(!busy) setRetry(null);}}>
      <p>{retry.request}</p><p>请先核对工单和 Router 历史，确认仍需处理此请求。</p>
      <Notice error={error}/>
      <footer className="dialog-actions"><button className="button" disabled={busy} onClick={()=>setRetry(null)}>取消</button>
        <button className="button primary" disabled={busy} onClick={submit}>确认重试</button></footer>
    </Dialog>}
  </section>;
}

function SessionInfo({s}) {
  const permissions=s.permissions;
  const facts=[
    ["会话 ID",s.sid || "尚未绑定"],["运行方式",modes[s.mode] || s.mode],
    ["进程 PID",s.pid],["启动器 PID",s.launcher],["最近心跳",s.seen && <DateLabel date={s.seen}/>],
    ["模型",s.model],["工作目录",s.dir],["待处理动作",s.pending],
    ["写入范围",writes[permissions?.write] || permissions?.write],["只读目录",permissions?.references?.join("、")],
    ["验证命令",permissions?.commands?.join("、")],
  ];
  return <dl className="fact-list">{facts.map(([name,value])=>value!=null && value!=="" ?
    <div key={name}><dt>{name}</dt><dd>{value}</dd></div> : null)}</dl>;
}

function History({s}) {
  const [tab,setTab]=useState("messages");
  const [older,setOlder]=useState(null), [loading,setLoading]=useState(false), [error,setError]=useState(null);
  const cursor=older ? older.nextMessages : s.nextMessages;
  const messages=[...new Map([...(older?.messages || []),...(s.messages || [])].map(m=>[m.seq,m])).values()];
  async function more() {
    setLoading(true);setError(null);
    try {
      const result=await api("/api/sessions/"+pathId(s.id)+"?messagesBefore="+cursor);
      if(result.historyError || result.sid!==s.sid) throw Error(result.historyError || "会话已变化，请重新打开");
      setOlder({nextMessages:result.nextMessages,messages:[...result.messages,...messages]});
    } catch(e) {setError(e);}
    finally {setLoading(false);}
  }
  return <section className="agent-history">
    <div className="detail-tabs">
      {[["messages","最近对话"],["runs","运行记录"],["info","会话信息"]].map(([key,label])=>
        <button key={key} aria-pressed={tab===key} onClick={()=>setTab(key)}>{label}</button>)}
    </div>
    {tab==="info" ? <SessionInfo s={s}/> : tab==="runs" ?
      s.runs?.length ? <ol className="agent-log">{s.runs.map(r=><li key={r.runId}>
        <strong>{modes[r.mode] || (s.role==="router"?"网页托管":"Worker")} · {runStates[r.status] || r.status}</strong>
        <p><DateLabel date={r.started}/>{r.ended && <> 至 <DateLabel date={r.ended}/></>}{r.pid && " · PID "+r.pid}</p>
        <small>运行 ID {r.runId}{r.sid && " · 会话 "+r.sid}</small>
      </li>)}</ol> : <p className="empty-detail">尚无运行记录</p> :
      <><Notice error={error}/>
      {messages.length ? <ol className="agent-log">{messages.slice().reverse().map(m=><li key={m.seq}>
        <div className="section-heading"><strong>{m.role==="user"?"你":titles[s.role]}</strong><small><DateLabel date={m.time}/></small></div>
        <SafeMarkdown>{m.text}</SafeMarkdown>
      </li>)}</ol> : <p className="empty-detail">暂无可显示的对话</p>}
      {cursor!=null && <button className="button load-more" disabled={loading} onClick={more}>查看更早对话</button>}</>}
  </section>;
}

function SessionDetail({id,main,autoOpen,onOpened,onChange,board,onTicket,navigate,queue}) {
  const path="/api/sessions/"+pathId(id);
  const detail=useResource(path,{interval:2200});
  const [terminal,setTerminal]=useState(autoOpen);
  const [request,setRequest]=useState(null), [busy,setBusy]=useState(false);
  const [error,setError]=useState(null), [notice,setNotice]=useState("");
  useEffect(()=>{if(autoOpen) onOpened();},[autoOpen]);
  async function submit(session,action,extra={}) {
    if(busy) return;
    setBusy(true);setError(null);setNotice("");
    try {
      const result=await api(path+"/actions",{body:{action,runId:session.runId ?? null,rev:session.rev,...extra}});
      setRequest(null);
      if(["exit","restart","release"].includes(action)) setTerminal(false);
      setNotice(result?.warning || ({start:"已请求启动。就绪后可打开网页终端。",exit:"已请求退出，请查看运行状态。",
        restart:"已请求重启。就绪后可重新打开网页终端。",release:"已提交核对依据。"}[action] || ""));
      detail.reload();onChange();
    } catch(e) {setError(e);}
    finally {setBusy(false);}
  }
  const s=detail.data;
  if(!s) return <Notice error={detail.error}>正在读取会话…</Notice>;
  const router=s.role==="router", offline=s.presence==="offline", online=s.presence==="online";
  const access=router?null:workerTerminal(s);
  const canOpen=router?(online || offline):access.canOpen;
  const canStart=!router && offline && !["stopped","check"].includes(s.phase) && (!s.sid || s.hasSession);
  const running=router?s.phase==="working":s.busy;
  const locked=busy || !!s.controlPending || running || (!router && !s.controllable);
  const confirm=action=>{setError(null);setRequest({action,session:s});};
  return <article className="agent-panel agent-detail">
    <header className="agent-heading">
      <div><small>{main?"主 Router":titles[s.role]} · {s.id} · {s.project || "全部项目"}</small>
        <h2>{s.name}</h2></div><Presence value={s.presence}/>
    </header>
    <p className="agent-summary">{[(!router || online) && workLabel(s),
      s.pid && ("PID "+s.pid),s.model,s.archived && "已归档"].filter(Boolean).join(" · ")}</p>
    <div className="agent-actions">
      {!terminal && canOpen && <button className="button primary" onClick={()=>setTerminal(true)}><Icon name="terminal"/>打开网页终端</button>}
      {canStart && !terminal && <button className={"button"+(!s.sid?" primary":"")} disabled={busy} onClick={()=>submit(s,"start")}>启动 Worker</button>}
      {online && <><button className="button" disabled={locked} onClick={()=>confirm("exit")}>退出进程</button>
        <button className="button" disabled={locked || s.phase==="check"} onClick={()=>confirm("restart")}>重新启动</button></>}
      {s.presence==="unknown" && <button className="button danger" disabled={busy} onClick={()=>confirm("release")}>核对并释放占用</button>}
      {!router && <button className="button" onClick={()=>onTicket(id)}>处理工单</button>}
    </div>
    {router && <p className="agent-hint">{main && "网页交办和未单独指定处理方式的外部新请求会在这里排队。"}在终端中直接讨论。确定要派工时，输入 <code>/osa run {s.project || "项目名"} 任务内容</code>。</p>}
    {canStart && !terminal && <p className="agent-hint">启动 Worker 会打开托管进程。若工单还未排队，请在「处理工单」中开始执行。</p>}
    {!router && offline && s.sid && !s.hasSession && <Notice>找不到原会话文件，请先核对历史。</Notice>}
    {running && <p className="agent-hint">请等当前工作结束后再退出或重启。</p>}
    {online && !router && !s.controllable && <p className="agent-hint">当前 Worker 尚不可远程控制。请核对原终端或等待下一次心跳。</p>}
    {!router && !terminal && (!offline || canOpen) && <p className="agent-hint">{access.hint}</p>}
    {s.reason && <p className="ticket-reason">{s.reason}</p>}
    <Notice error={s.historyError}/>
    {s.controlPending && <Notice>正在等待{s.controlPending==="exit"?"退出":"重启"}…</Notice>}
    <Notice error={detail.error}/><Notice error={!request && error}>{notice}</Notice>
    {terminal && <Suspense fallback={<p>正在加载终端…</p>}>
      <Terminal path={"/api/"+(router?"routers":"tickets")+"/"+pathId(id)+"/terminal"} onClose={()=>setTerminal(false)}/>
    </Suspense>}
    <div className="agent-tools">
      <button className="text-button" disabled={busy} aria-pressed={!!s.favorite}
        onClick={()=>submit(s,"favorite",{value:!s.favorite})}><Icon name="star" size={15}/>{s.favorite?"取消收藏":"收藏"}</button>
      <button className="text-button" disabled={busy} onClick={()=>confirm("rename")}>重命名</button>
      {!main && <button className="text-button" disabled={busy} title="归档只影响列表，不停止进程或工单"
        onClick={()=>submit(s,"archive",{value:!s.archived})}>{s.archived?"取消归档":"归档"}</button>}
      {router && !main && !s.project && !s.archived &&
        <button className="text-button" disabled={busy} onClick={()=>confirm("makeMain")}>设为主 Router</button>}
    </div>
    {s.routerId && <p>来源 Router <button className="text-button" onClick={()=>navigate({page:"router",session:s.routerId})}>{s.routerId}</button></p>}
    {queue}
    {router && <section className="agent-tickets"><h3>关联工单</h3>
      {!s.tickets?.length && <p className="empty-detail">本会话派出的工单会显示在这里。</p>}
      {s.tickets?.map(ticket=>{
        const t=board?.tickets?.find(t=>t.id===ticket);
        return <button key={ticket} onClick={()=>onTicket(ticket)}>
          <strong>{ticket}</strong><span>{t?.goal || "查看工单"}</span><small>{t?.label}</small>
        </button>;
      })}
    </section>}
    <History key={s.sid} s={s}/>
    {request && <ConfirmAction request={request} busy={busy} error={error} onClose={()=>{setRequest(null);setError(null);}} onSubmit={submit}/>}
  </article>;
}

const filters=[["active","未归档"],["online","在线"],["offline","离线"],["unknown","待核对"],["favorite","收藏"],["archived","已归档"],["all","全部"]];
const workerFilters=[["busy","执行中"],["queued","排队"],["waiting","待答复"],["review","待验收"],["unknown","待核对"]];
function matches(s,filter) {
  if(filter==="all") return true;
  if(filter==="archived" || filter==="favorite") return s[filter];
  if(filter==="active") return !s.archived;
  if(filter==="unknown") return s.presence==="unknown" || s.phase==="check";
  if(filter==="busy") return s.presence==="online" && s.busy;
  if(filter==="queued") return s.presence==="offline" && s.pending>0 && s.phase==="working";
  if(["waiting","review"].includes(filter)) return s.phase===filter;
  return s.presence===filter;
}

export function AgentPage({page,selected,board,navigate,onTicket,onChange}) {
  const feed=useResource("/api/sessions",{interval:2000});
  const [project,setProject]=useState(""), [query,setQuery]=useState(""), [role,setRole]=useState("");
  const [filter,setFilter]=useState("active"), [creating,setCreating]=useState(false);
  const [autoOpen,setAutoOpen]=useState(null), [initial,setInitial]=useState(null);
  const [sources,setSources]=useState(false);
  const {sessions=[],projects=[],submissions=[],mainRouterId}=feed.data || {};
  const records=sessions.filter(s=>(page==="sessions"? !role || s.role===role : s.role===page) &&
    (!project || s.project===project || (s.role==="router" && !s.project)) &&
    [s.id,s.name,s.project,s.sid,s.routerId,s.id===mainRouterId?"主 Router":"",...(s.tickets || [])].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const rows=records.filter(s=>matches(s,filter)).sort((a,b)=>Number(b.id===mainRouterId)-Number(a.id===mainRouterId) ||
    Number(!!b.favorite)-Number(!!a.favorite) ||
    String(b.updated || "").localeCompare(String(a.updated || "")));
  // Polls may reorder the list. Never switch the terminal while the user is typing.
  const preferred=rows[0]?.id;
  const id=selected || initial || preferred;
  useEffect(()=>{if(!selected && !initial && preferred) setInitial(preferred);},[selected,initial,preferred]);
  function choose(value) {navigate({page,session:value});}
  function resetSelection() {setInitial(null);if(selected) choose(null);}
  return <main className="agent-page">
    <header className="agent-title">
      <h1>{titles[page]}</h1>
      {page==="router" && <div className="agent-actions">
        <button className="button" onClick={()=>setSources(true)}>外部来源</button>
        <button className="button" onClick={()=>setCreating(true)}><Icon name="plus"/>新建 Router</button>
      </div>}
    </header>
    <Notice error={feed.error}/>
    <div className="agent-filters">
      <label className="agent-search"><Icon name="search"/><input type="search" aria-label="搜索会话" placeholder="搜索名称、会话 ID 或工单号"
        value={query} onChange={e=>{setQuery(e.target.value);resetSelection();}}/></label>
      <select aria-label="按项目筛选" value={project} onChange={e=>{setProject(e.target.value);resetSelection();}}><ProjectOptions projects={projects}/></select>
      {page==="sessions" && <select aria-label="按角色筛选" value={role} onChange={e=>{setRole(e.target.value);resetSelection();}}>
        <option value="">全部角色</option><option value="router">Router</option><option value="worker">Worker</option>
      </select>}
      <select aria-label="按状态筛选" value={filter} onChange={e=>{setFilter(e.target.value);resetSelection();}}>
        {[...filters,...(page==="worker"?workerFilters.slice(0,-1):[])].map(([key,label])=>
          <option key={key} value={key}>{label} · {records.filter(s=>matches(s,key)).length}</option>)}
      </select>
      <button className="text-button" onClick={feed.reload}>刷新</button>
    </div>
    {page==="worker" && <div className="worker-counts" role="group" aria-label="按工作状态筛选">
      {workerFilters.map(([key,label])=><button key={key} aria-pressed={filter===key}
        onClick={()=>{setFilter(filter===key?"active":key);resetSelection();}}>
        {label}<strong>{records.filter(s=>matches(s,key)).length}</strong>
      </button>)}
    </div>}
    <div className="agent-layout">
      <section className="agent-panel agent-list" aria-label={titles[page]+"列表"}>
        <h2>{titles[page]} <span>{rows.length}</span></h2>
        {rows.map(s=><button key={s.id} aria-current={id===s.id?"true":undefined} onClick={()=>choose(s.id)}>
          <span className="agent-row-title">{s.favorite && <Icon name="star" size={15}/>}{s.name}</span>
          <Presence value={s.presence}/>
          <small>{s.id===mainRouterId && <strong className="main-router-label">默认</strong>}{s.id} · {s.project || "全部项目"}{s.mode && " · "+(modes[s.mode] || s.mode)}</small>
          <small>{workLabel(s)}{s.pending>0 && " · 待处理 "+s.pending} · <DateLabel date={s.updated}/></small>
        </button>)}
        {!rows.length && <p className="empty-detail">{feed.loading?"正在读取…":"没有匹配的记录"}</p>}
      </section>
      <div className="agent-focus">
        {id ? <SessionDetail key={id} id={id} main={id===mainRouterId} autoOpen={autoOpen===id} onOpened={()=>setAutoOpen(null)}
          queue={page==="router" && <DispatchHistory
            items={submissions.filter(r=>(r.routerId===id || (!r.routerId && id===mainRouterId)) && (!project || r.project===project))}
            onTicket={onTicket} onChange={feed.reload}/>}
          onChange={()=>{feed.reload();onChange();}} board={board} onTicket={onTicket} navigate={navigate}/> :
          <section className="agent-panel agent-empty">
            <Icon name={page==="router"?"agents":"terminal"} size={34}/>
            <h2>{page==="router"?"和 Router 讨论下一项任务":"选择要查看的"+titles[page].replace("管理","")}</h2>
            <p>{page==="router"?"新建会话后可以持续讨论、派工和查看关联工单。":"试试切换筛选条件，或在看板新建工单。"}</p>
          </section>}
      </div>
    </div>
    {sources && <Sources routers={sessions.filter(s=>s.role==="router")} onClose={()=>setSources(false)}/>}
    {creating && <NewRouter projects={projects} project={project} onClose={()=>setCreating(false)} onCreated={id=>{
      setCreating(false);setQuery("");setProject("");setFilter("active");setAutoOpen(id);feed.reload();choose(id);
    }}/>}
  </main>;
}
