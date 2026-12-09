import {randomUUID} from "node:crypto";
import {basename,isAbsolute} from "node:path";
import {requireThat as must,text} from "./common.mjs";
import {interrupt,readWorkerText,workerTextLimit} from "./workflow.mjs";

export function attachmentList(t) {
  return (t.attachments ?? []).map(({id,name,source,bytes})=>({id,name,source,bytes}));
}

export function ticketAttachments(api,op,p,a,t) {
  const attachments=t.attachments ?? [];
  if(op==="attachment.read") {
    must(a.kind==="worker","仅绑定的 Worker 可读取本单附件");
    api.verify(t,a);
    const item=attachments.find(entry=>entry.id===p.attachment);
    must(item,"找不到本单附件");
    return {id:item.id,name:item.name,content:item.content};
  }
  must(a.kind==="local" && !a.binding && a.source!=="model","仅本机操作者可管理工单附件");
  if(op==="attachment.remove") {
    must(Object.keys(p).every(key=>["id","attachment"].includes(key)),"移除附件只接受工单和附件编号");
    const item=attachments.find(entry=>entry.id===p.attachment);
    must(item,"找不到本单附件");
    t.attachments=attachments.filter(entry=>entry!==item);
    t.revision++;
    t.planApproved=false;
    if(t.phase==="working") t.phase="paused";
    interrupt(api.db,t,"已移除附件，请核对仍可使用的资料");
    return api.view(api.save(t,"attachment-remove",{attachment:item.id,name:item.name}));
  }
  must(Object.keys(p).every(key=>["id","path","name","text"].includes(key)) &&
    Number(p.path!==undefined)+Number(p.text!==undefined)===1,"请选择一个 UTF-8 文件或一段文本");
  must(!["stopped","accepted"].includes(t.phase),"请先重开已结束工单");
  must(attachments.length<12,"同单最多保留 12 个附件");
  const path=p.path===undefined ? null : text(p.path,"附件路径",4096);
  must(!path || isAbsolute(path),"附件文件请使用绝对路径");
  const name=text(p.name ?? (path && basename(path)),"附件名称",200);
  const content=path ? readWorkerText(path) : p.text;
  must(typeof content==="string" && content.trim() && !content.includes("\0") &&
    Buffer.byteLength(content,"utf8")<=workerTextLimit,"请提供不超过 256 KiB 的 UTF-8 附件内容");
  const item={id:randomUUID(),name,source:path ?? "摘录",bytes:Buffer.byteLength(content,"utf8"),content};
  t.attachments=[...attachments,item];
  return api.view(api.save(t,"attachment-add",{attachment:item.id,name,source:item.source,bytes:item.bytes}));
}
