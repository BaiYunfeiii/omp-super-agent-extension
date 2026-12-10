import React, { lazy, Suspense, useRef, useState } from "react";
import { api, pathId, useResource } from "./api.js";
import {workerTerminal} from "./worker-terminal.js";
import { DateLabel, Dialog, Icon, Notice, SafeMarkdown } from "./ui.jsx";

const TicketTerminal=lazy(()=>import("./ticket-terminal.jsx"));

const eventNames = {
  "report-stopped":"交付连续失败，已停止重试",
  create:"你 · 提交工单",run:"工单已排队",reserve:"Worker · 准备启动",bind:"Worker · 会话已连接",
  progress:"Worker · 进度",ask:"Worker · 等待答复",answer:"你 · 已答复",propose:"已记录候选",
  pause:"工单已暂停",resume:"工单已放行",feedback:"你 · 补充反馈",clue:"你 · 提供线索",
  block:"Worker · 报告阻塞",unblock:"Worker · 解除阻塞",restrict:"你 · 收紧权限",
  reopen:"你 · 重开工单",stop:"你 · 停止工单",report:"Worker · 已交付",accept:"你 · 已验收",
  command:"Worker · 执行验证", "launch-failed":"Worker 启动失败",interrupted:"工单已中断",
  uncertain:"需要核对执行结果",reconcile:"已核对执行结果","access-adopted":"你 · 采用项目权限",
  "access-tightened":"项目权限已收紧","attachment-add":"你 · 添加附件","attachment-remove":"你 · 移除附件",
};
const writeLabels = {readonly:"只读",files:"按文件授权",worktree:"本工单 worktree 可写"};
const composeLabels = {
  answer:{label:"你的答复",submit:"答复并继续"},feedback:{label:"反馈内容",submit:"提交反馈"},
  clue:{label:"技术线索",submit:"提交线索"},pause:{label:"暂停原因",submit:"确认暂停"},
  attach:{label:"附件内容",submit:"保存附件"},
};
const promptLabels = {
  restrict:"撤销本单写入和验证命令权限",stop:"停止当前工单",detach:"移除此附件",
};

function Timeline({items,messages=false}) {
  if (!items.length) return <p className="empty-detail">{messages?"还没有可显示的会话记录":"暂无工单记录"}</p>;
  return <ol className="timeline">
    {items.map(item=><li key={item.seq} className="timeline-item">
      <span className={"timeline-dot"+(!messages && ["report","accept"].includes(item.action)?" timeline-done":"")}/>
      <div className="timeline-copy">
        <div className="timeline-heading">
          <strong>{messages ? (item.role==="user"?"你":"Worker") : (eventNames[item.action] || item.action)}
            {item.version && <span className="event-version"> {item.version}</span>}
          </strong><DateLabel date={item.time}/>
        </div>
        {item.name && <code>{item.name}</code>}
        {Number.isInteger(item.exitCode) && <span className="exit-code">退出码 {item.exitCode}</span>}
        {item.text && <SafeMarkdown>{item.text}</SafeMarkdown>}
      </div>
    </li>)}
  </ol>;
}

function Delivery({delivery}) {
  if (!delivery) return null;
  return <section className="detail-section delivery" aria-label="当前交付">
    <h3>交付 {delivery.version}</h3>
    <SafeMarkdown>{delivery.summary}</SafeMarkdown>
    {delivery.checks && <div className="delivery-checks"><Icon name="check"/>
      <div><strong>验证结果</strong><SafeMarkdown>{delivery.checks}</SafeMarkdown></div>
    </div>}
    {delivery.files.length>0 && <ul className="delivery-files">{delivery.files.map(file=><li key={file}><code>{file}</code></li>)}</ul>}
  </section>;
}

function ReportDraft({failure}) {
  const field=useRef(null);
  const [notice,setNotice]=useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(failure.raw);
      setNotice("已复制原始草稿");
    } catch {
      field.current?.focus();
      field.current?.select();
      setNotice("请手动复制已选中的草稿");
    }
  }
  return <details className="report-draft">
    <summary>第 {failure.attempt} 次提交 · 查看草稿（{failure.raw.length.toLocaleString()} 字符） <DateLabel date={failure.at}/></summary>
    <p>{failure.error}</p>
    <textarea ref={field} aria-label={"第 "+failure.attempt+" 次原始草稿"} readOnly
      value={failure.raw} rows={7} spellCheck={false}/>
    <div className="inline-actions">
      <button className="button" type="button" onClick={copy}>复制原始草稿</button>
      <span role="status">{notice}</span>
    </div>
  </details>;
}

function ReportFailures({failures,delivered,id}) {
  if(!failures?.length) return null;
  const drafts=failures.map(f=><ReportDraft key={f.at+"-"+f.attempt} failure={f}/>);
  if(delivered) return <details className="report-archive">
    <summary>查看此前未通过的草稿（{failures.length}）</summary>{drafts}
  </details>;
  const latest=failures[0];
  return <section className="detail-section question report-failures" aria-label="交付校验">
    <h3>{latest.stopped?"本轮交付已停止重试":"最近一次交付未通过"}</h3>
    <p className="report-error">{latest.error}</p>
    {latest.stopped && <p>补交前请先复制并保存完整草稿。运行 <code>osa inspect {id}</code> 查看未决动作。
      若有待核对动作，确认 Worker 已退出并核实实际结果后，用 <code>osa reconcile</code> 逐项处理。
      复制草稿不会提交或验收。</p>}
    {drafts}
  </section>;
}

function Permissions({ticket,onProjectSettings,onAction,busy}) {
  return <section className="detail-section permission-details">
    <div className="section-heading">
      <h3>生效权限</h3>
      <button type="button" className="text-button" onClick={()=>onProjectSettings(ticket.project)}>打开项目设置</button>
    </div>
    <dl className="fact-list">
      <div><dt>权限来源</dt><dd>项目 {ticket.project}{ticket.files.length?" · 工单文件授权":""}</dd></div>
      <div><dt>工作目录</dt><dd><code>{ticket.dir}</code></dd></div>
      <div><dt>写入范围</dt><dd>{writeLabels[ticket.access.write] || ticket.access.write}
        {!!ticket.files.length && <ul>{ticket.files.map(file=><li key={file}><code>{file}</code></li>)}</ul>}
      </dd></div>
      <div><dt>只读资料目录</dt><dd>{ticket.access.readRoots.length ?
        <ul>{ticket.access.readRoots.map(root=><li key={root}><code>{root}</code></li>)}</ul> : "未配置"}</dd></div>
      <div><dt>验证命令</dt><dd>{ticket.access.commands.join("、") || "未配置"}</dd></div>
    </dl>
    {ticket.actions.includes("adopt") && <button className="button" disabled={busy}
      onClick={()=>onAction({action:"adopt"})}>采用项目权限</button>}
  </section>;
}

function Attachments({ticket,busy,onAttach,onDetach}) {
  return <section className="detail-section">
    <div className="section-heading">
      <h3>附件</h3>
      {ticket.actions.includes("attach") && <button className="button" disabled={busy} onClick={onAttach}>
        <Icon name="plus" size={17}/>添加附件
      </button>}
    </div>
    {ticket.attachments.length ? <ul className="attachment-list">
      {ticket.attachments.map(item=><li key={item.id}>
        <div><strong>{item.name}</strong><span>{item.source} · {item.bytes.toLocaleString()} 字节</span></div>
        {ticket.actions.includes("detach") && <button className="text-button" type="button"
          onClick={()=>onDetach(item.id)} disabled={busy}>移除</button>}
      </li>)}
    </ul> : <p className="empty-detail">暂无附件</p>}
  </section>;
}

function Compose({form,setForm,busy,onSubmit}) {
  const info=composeLabels[form.action];
  function field(key,value) {
    setForm(current=>({...current,[key]:value}));
  }
  async function useFile(event) {
    const file=event.target.files?.[0];
    if (!file) return;
    if (file.size>256*1024) {
      field("error","附件不能超过 256 KiB");
      return;
    }
    try {
      const content=new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
      setForm(current=>current?.action==="attach" ? {...current,name:file.name,text:content,error:null} : current);
    } catch {
      field("error","请选择 UTF-8 文本文件");
    }
  }
  return <form id="ticket-compose" className="ticket-compose" onSubmit={event=>{event.preventDefault();onSubmit();}}>
    {form.action==="attach" && <>
      <label htmlFor="attachment-file">从文件读取</label>
      <input id="attachment-file" type="file" onChange={useFile}/>
      <label htmlFor="attachment-name">附件名称</label>
      <input id="attachment-name" value={form.name || ""} onChange={event=>field("name",event.target.value)}
        required maxLength="200"/>
    </>}
    <label htmlFor="ticket-compose-text">{info.label}</label>
    <textarea id="ticket-compose-text" value={form.text || ""} onChange={event=>field("text",event.target.value)}
      required={form.action!=="pause"} rows="4" maxLength={form.action==="attach"?262144:16000}/>
    <Notice error={form.error}/>
    <div className="inline-actions">
      <button className="button" type="button" disabled={busy} onClick={()=>setForm(null)}>取消</button>
      <button className="button primary" type="submit" disabled={busy}>{info.submit}</button>
    </div>
  </form>;
}

export function TicketDetail({id,onClose,onBoardChange,onProjectSettings,onWorker}) {
  const basePath="/api/tickets/"+pathId(id);
  const resource=useResource(basePath,{interval:1800});
  const ticket=resource.data?.ticket;
  // A running older Gateway can serve the new UI before it is restarted.
  const legacy=useResource(ticket?.presence==="online" && ticket.mode===undefined
    ? "/api/sessions/"+pathId(id) : null,{interval:1800});
  const access=workerTerminal({...ticket,mode:ticket?.mode ?? legacy.data?.mode});
  const [tab,setTab]=useState("history");
  const [terminal,setTerminal]=useState(false);
  const [more,setMore]=useState({});
  const [loadingMore,setLoadingMore]=useState(false);
  const [busy,setBusy]=useState(false);
  const [feedback,setFeedback]=useState(null);
  const [form,setForm]=useState(null);
  const [prompt,setPrompt]=useState(null);
  const messages=tab==="messages";
  const cursorField=messages?"nextMessages":"nextHistory";
  const cursor=Object.hasOwn(more,cursorField)?more[cursorField]:resource.data?.[cursorField];
  const items=mergePages(more[tab],resource.data?.[tab]);
  const actions=ticket?.actions || [];

  function startForm(action,extra={}) {
    setForm({action,rev:ticket.rev,...extra,text:""});
    setPrompt(null);
    setFeedback(null);
  }
  function confirm(action,extra={}) {
    setPrompt({action,rev:ticket.rev,...extra});
    setForm(null);
    setFeedback(null);
  }
  async function mutate(input) {
    setBusy(true);
    setFeedback(null);
    try {
      const result=await api(basePath+"/actions",{body:input});
      setForm(null);
      setPrompt(null);
      setFeedback(result.warning || (input.action==="open"?"已请求打开原生 OMP 会话":"操作已保存"));
      resource.reload();
      onBoardChange();
    } catch (error) {
      setFeedback(error);
      setPrompt(null);
      resource.reload();
    } finally {setBusy(false);}
  }
  function submitForm() {
    const {action,question,block,name,text,error}=form;
    if(error) return;
    const input={action,rev:form.rev};
    if(question) input.question=question;
    if(block) input.block=block;
    if(name) input.name=name.trim();
    if(text.trim()) input.text=form.action==="attach"?text:text.trim();
    mutate(input);
  }
  async function loadMore() {
    const field=messages?"messagesBefore":"historyBefore";
    setLoadingMore(true);
    try {
      const page=await api(basePath+"?"+field+"="+pathId(cursor));
      setMore(current=>({...current,[tab]:mergePages(page[tab],items),[cursorField]:page[cursorField]}));
    } catch(error) {setFeedback(error);}
    finally {setLoadingMore(false);}
  }
  return <Dialog title={ticket ? ticket.goal:id} titleId="ticket-title" onClose={onClose} side>
    <Notice error={resource.error}/>
    {resource.loading && <p role="status">正在读取工单…</p>}
    {ticket && <div className="ticket-detail">
      <div className="ticket-meta">
        <span>{ticket.project} / {ticket.id} <span className={"badge "+(ticket.column==="attention"?"amber":"neutral")}>{ticket.label}</span></span>
        <div className="terminal-actions">
          <button type="button" className="button" onClick={onWorker}>管理 Worker</button>
          {!terminal && <button type="button" className="button" disabled={!access.canOpen}
            title={access.hint}
            onClick={()=>setTerminal(true)}><Icon name="terminal" size={17}/>打开网页终端</button>}
          <button type="button" className="button" onClick={()=>mutate({action:"open"})} disabled={busy || !access.canOpen}>
            打开原生 OMP
          </button>
        </div>
      </div>
      {!terminal && <p className="ticket-reason">{access.hint}</p>}
      {terminal && <Suspense fallback={<p role="status">正在加载终端…</p>}>
        <TicketTerminal path={basePath+"/terminal"} onClose={()=>setTerminal(false)}/>
      </Suspense>}
      {ticket.reason && <p className="ticket-reason">{ticket.reason}</p>}
      {ticket.question && <section className="detail-section question">
        <h3>等待答复 <span className="ticket-id">{ticket.question.id}</span></h3>
        <SafeMarkdown>{ticket.question.text}</SafeMarkdown>
        {actions.includes("answer") && form?.action!=="answer" && <button className="button primary" disabled={busy}
          onClick={()=>startForm("answer",{question:ticket.question.id})}>答复并继续</button>}
      </section>}
      {ticket.block && <section className="detail-section question">
        <h3>技术阻塞 <span className="ticket-id">{ticket.block.id}</span></h3>
        <SafeMarkdown>{ticket.block.reason}</SafeMarkdown>
        {actions.includes("clue") && <button className="button" disabled={busy}
          onClick={()=>startForm("clue",{block:ticket.block.id})}>补充技术线索</button>}
      </section>}
      <Delivery delivery={ticket.delivery}/>
      <ReportFailures failures={resource.data?.reportFailures} delivered={!!ticket.delivery} id={id}/>
      <div className="ticket-actions">
        {actions.includes("feedback") && <button className="button" disabled={busy}
          onClick={()=>startForm("feedback")}>{ticket.phase==="review"?"要求返工":"补充反馈"}</button>}
        {actions.includes("run") && <button className="button primary" disabled={busy}
          onClick={()=>mutate({action:"run",rev:ticket.rev})}>{ticket.phase==="open"?"开始执行":"继续执行"}</button>}
        {actions.includes("resume") && <button className="button primary" disabled={busy}
          onClick={()=>mutate({action:"resume",hold:ticket.hold.id,rev:ticket.rev})}>放行并继续</button>}
        {actions.includes("accept") && <button className="button primary" disabled={busy}
          onClick={()=>mutate({action:"accept",version:ticket.delivery.version})}>验收 {ticket.delivery.version}</button>}
        {actions.includes("reopen") && <button className="button" disabled={busy}
          onClick={()=>mutate({action:"reopen",rev:ticket.rev})}>重开工单</button>}
        {actions.includes("pause") && !ticket.hold && <button className="button" disabled={busy}
          onClick={()=>startForm("pause")}>暂停</button>}
      </div>
      <Notice error={feedback instanceof Error?feedback:null}>{typeof feedback==="string"?feedback:null}</Notice>
      {prompt && <div className="ticket-compose" aria-label="确认操作">
        <p>{promptLabels[prompt.action]}？</p>
        <div className="inline-actions">
          <button type="button" className="button" onClick={()=>setPrompt(null)} disabled={busy}>取消</button>
          <button type="button" className="button danger" onClick={()=>mutate(prompt)} disabled={busy}>确认</button>
        </div>
      </div>}
      {form && <Compose form={form} setForm={setForm} busy={busy} onSubmit={submitForm}/>}
      <div className="detail-tabs" aria-label="时间线视图">
        <button type="button" aria-pressed={!messages} onClick={()=>setTab("history")}>工单记录</button>
        <button type="button" aria-pressed={messages} onClick={()=>setTab("messages")}>OMP 会话</button>
      </div>
      {cursor!=null && <button type="button" className="button load-more" onClick={loadMore} disabled={loadingMore}>
        {loadingMore?"正在读取…":"加载更早记录"}
      </button>}
      {messages && resource.data?.historyError
        ? <Notice error={resource.data.historyError}/>
        : <Timeline items={items} messages={messages}/>}
      <Attachments ticket={ticket} busy={busy} onAttach={()=>startForm("attach")}
        onDetach={attachment=>confirm("detach",{attachment})}/>
      <Permissions ticket={ticket} onProjectSettings={onProjectSettings}
        onAction={input=>mutate({...input,rev:ticket.rev})} busy={busy}/>
      {(actions.includes("restrict") || actions.includes("stop")) && <div className="ticket-actions secondary-actions">
        {actions.includes("restrict") && <button type="button" className="button" disabled={busy}
          onClick={()=>confirm("restrict")}>收紧工单权限</button>}
        {actions.includes("stop") && <button type="button" className="button" disabled={busy}
          onClick={()=>confirm("stop")}>停止工单</button>}
      </div>}
    </div>}
  </Dialog>;
}

function mergePages(older=[],latest=[]) {
  return [...new Map([...older,...latest].map(item=>[item.seq,item])).values()].sort((a,b)=>a.seq-b.seq);
}
