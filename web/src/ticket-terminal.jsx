import React, {useEffect,useRef,useState} from "react";
import {Terminal} from "@xterm/xterm";
import {FitAddon} from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

export default function TicketTerminal({path,onClose}) {
  const panel=useRef(null), socket=useRef(null);
  const [attempt,retry]=useState(0);
  const [status,setStatus]=useState({});
  useEffect(()=>{
    setStatus({});
    const url=new URL(path,location.href);
    url.protocol=location.protocol==="https:"?"wss:":"ws:";
    const ws=new WebSocket(url);
    socket.current=ws;
    const term=new Terminal({
      fontFamily:'Consolas, "Cascadia Mono", monospace',fontSize:14,scrollback:500,
      disableStdin:true,theme:{background:"#111820",foreground:"#f2f4f8"},
    });
    const fit=new FitAddon();
    term.loadAddon(fit);
    term.open(panel.current);
    let writer=false, closed=false, backlog=0, rendering=Promise.resolve();
    function send(msg) {
      if(writer && ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify(msg));
    }
    function resize() {
      const size=fit.proposeDimensions();
      if(!size || !writer) return;
      const cols=Math.min(500,Math.max(30,size.cols)), rows=Math.min(200,Math.max(10,size.rows));
      if(cols!==term.cols || rows!==term.rows) send({type:"resize",cols,rows});
    }
    function finish(message) {
      if(closed) return;
      closed=true;
      writer=false;
      term.options.disableStdin=true;
      setStatus({message});
      ws.close();
    }
    const observer=new ResizeObserver(resize);
    observer.observe(panel.current);
    term.onData(data=>{
      // Bound each input frame, including JSON escaping for control characters.
      for(let i=0;i<data.length;) {
        let end=Math.min(i+8192,data.length);
        if(end<data.length && /[\uD800-\uDBFF]/.test(data[end-1])) end--;
        send({type:"input",data:data.slice(i,end)});
        i=end;
      }
    });
    ws.onmessage=event=>{
      if(closed) return;
      const msg=JSON.parse(event.data);
      if(msg.type==="exit") return finish("OMP 已退出，退出码 "+msg.code);
      if(msg.type==="error") return finish(msg.message);
      if(msg.type==="control" || msg.type==="snapshot") {
        writer=msg.writer;
        term.options.disableStdin=!writer;
        setStatus({connected:true,writer});
        if(writer) term.focus();
      }
      // xterm parses writes asynchronously. Apply later resizes after prior output.
      backlog+=event.data.length;
      if(backlog>4*1024*1024) return finish("终端输出过快，请重新连接以读取当前画面");
      rendering=rendering.then(async()=>{
        if(socket.current!==ws) return;
        if(msg.type==="snapshot" || msg.type==="resize") term.resize(msg.cols,msg.rows);
        if(msg.data) await new Promise(done=>term.write(msg.data,done));
        if(socket.current===ws && (msg.type==="snapshot" || msg.type==="control")) resize();
        backlog-=event.data.length;
      });
    };
    ws.onclose=()=>finish("连接已断开。可重新连接，工作台重启后请从新链接登录。");
    return ()=>{
      closed=true;
      socket.current=null;
      observer.disconnect();
      ws.close();
      term.dispose();
    };
  },[path,attempt]);
  function toggle() {
    const ws=socket.current;
    if(ws?.readyState===WebSocket.OPEN) ws.send(JSON.stringify({type:status.writer?"release":"claim"}));
  }
  return <section className="detail-section live-terminal" aria-label="OMP 网页终端">
    <div className="section-heading">
      <h3>OMP 终端</h3>
      <div className="terminal-actions">
        {status.connected && <button className="button" type="button" onClick={toggle}>
          {status.writer?"释放输入权":"申请输入权"}
        </button>}
        {status.message && <button className="button" type="button" onClick={()=>retry(n=>n+1)}>重新连接</button>}
        <button className="button" type="button" onClick={onClose}>断开终端</button>
      </div>
    </div>
    <p role="status">{status.connected ?
      <><strong>{status.writer?"可输入":"只读"}</strong> · {status.writer?"断开后 Worker 继续运行。输入 /quit 可退出 OMP。":"请先在其他窗口释放输入权，再申请。"}</> :
      status.message || "正在连接原会话…"}</p>
    <div className="terminal-viewport" ref={panel}
      onKeyDown={event=>{if(event.key==="Escape") event.preventDefault();}}/>
  </section>;
}
