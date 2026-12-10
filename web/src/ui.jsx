import React, { useEffect, useRef } from "react";
import Markdown from "react-markdown";

const paths = {
  agents:<><circle cx="12" cy="5" r="3"/><circle cx="5" cy="18" r="3"/><circle cx="19" cy="18" r="3"/><path d="m10.5 8-4 7m7-7 4 7M8 18h8"/></>,
  star:<path d="m12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-.9Z"/>,
  search:<><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></>,
  ticket:<><path d="M20 8V5H4v3a3 3 0 0 1 0 6v3h16v-3a3 3 0 0 1 0-6Z"/><path d="M9 9h6m-6 4h4"/></>,
  settings:<><circle cx="12" cy="12" r="3"/><path d="m10 3-.6 2.4-2 .9-2.2-1.1-2 2 1.1 2.2-.9 2L1 12v2l2.4.6.9 2-1.1 2.2 2 2 2.2-1.1 2 .9L10 23h3l.6-2.4 2-.9 2.2 1.1 2-2-1.1-2.2.9-2L22 14v-2l-2.4-.6-.9-2 1.1-2.2-2-2-2.2 1.1-2-.9L13 3Z" transform="translate(1 0) scale(.92)"/></>,
  filter:<path d="M3 5h18l-7 8v5l-4 2v-7L3 5Z"/>,
  chevron:<path d="m8 10 4 4 4-4"/>,
  close:<path d="m6 6 12 12M18 6 6 18"/>,
  terminal:<><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m7 9 3 3-3 3m5 0h5"/></>,
  plus:<path d="M12 5v14M5 12h14"/>,
  folder:<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z"/>,
  check:<path d="m5 12 4 4L19 6"/>,
};

export function Icon({name,size=18}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

export function Notice({error, children}) {
  if (!error && !children) return null;
  return <div className={error?"notice notice-error":"notice"} role={error?"alert":"status"}>
    {error ? (error.message || (typeof error==="string"?error:"操作失败")) : children}
  </div>;
}

export function Dialog({title,titleId,onClose,children,side=false}) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={side?"dialog side-dialog":"dialog"}
    aria-labelledby={titleId} onCancel={event=>{event.preventDefault();onClose();}}
    onClick={event=>{
      if(event.target!==event.currentTarget) return;
      const {left,right,top,bottom}=event.currentTarget.getBoundingClientRect();
      if(event.clientX<left || event.clientX>right || event.clientY<top || event.clientY>bottom) onClose();
    }}>
    <div className="dialog-content">
      <header className="dialog-header">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><Icon name="close"/></button>
      </header>
      {children}
    </div>
  </dialog>;
}

export function DateLabel({date}) {
  if (!date) return null;
  const value = new Date(date);
  if (Number.isNaN(value.getTime())) return null;
  return <time dateTime={value.toISOString()}>{new Intl.DateTimeFormat("zh-CN",{
    month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",
  }).format(value)}</time>;
}

export function SafeMarkdown({children}) {
  return <div className="markdown">
    <Markdown skipHtml disallowedElements={["img"]} components={{
      a:({href,children})=>/^https?:\/\//i.test(href || "") ?
        <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
    }}>{children || ""}</Markdown>
  </div>;
}
