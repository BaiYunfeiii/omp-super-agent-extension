import {randomBytes, timingSafeEqual} from "node:crypto";
import {isAbsolute, join, resolve} from "node:path";
import {Hono} from "hono";
import {getCookie, setCookie} from "hono/cookie";
import {openWorkerTerminal} from "./desktop.mjs";
import {shouldWakeDispatcher, startDispatcher} from "./start-dispatcher.mjs";
import {applySettings, boardData, settingsData, ticketData, workbenchAction} from "./workbench-data.mjs";
import {createGatewayDispatch} from "./web-dispatch.mjs";
import {sessionList,sessionDetail,newRouter,rememberRouter,sessionAction} from "./sessions.mjs";
import {hasTerminal,linkTerminal} from "./terminal-client.mjs";
import {httpInbox} from "./http-inbox.mjs";
import {listRouterSources,setRouterSource} from "./listener.mjs";

const sessionLifetime=12*60*60;
const contentPolicy=[
  "default-src 'self'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
  "object-src 'none'", "img-src 'self'", "style-src 'self' 'unsafe-inline'",
].join("; ");

function secret() { return randomBytes(32).toString("base64url"); }
function matches(candidate, expected) {
  return typeof candidate==="string" && candidate.length===expected.length &&
    Buffer.byteLength(candidate)===expected.length &&
    timingSafeEqual(Buffer.from(candidate),Buffer.from(expected));
}

async function json(c) {
  if(c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase()!=="application/json")
    throw Error("请使用 JSON 提交");
  const value=await c.req.json();
  if(!value || typeof value!=="object" || Array.isArray(value)) throw Error("请提交有效的请求对象");
  return value;
}

export async function startWorkbench({store, command, entry, assets, port=0, openNative=openWorkerTerminal}) {
  const root=resolve(assets);
  const index=Bun.file(join(root,"index.html"));
  if(!await index.exists()) throw Error("WebUI 尚未构建，请运行 npm.cmd ci 和 npm.cmd run web:build");

  const login=secret(), session=secret(), sessionName="osa_workbench_"+randomBytes(8).toString("hex");
  const loginDeadline=Date.now()+15*60_000;
  let sessionDeadline=0, used=false, origin;
  const app=new Hono();
  const dispatch=createGatewayDispatch({store,command,entry});
  const inbox=httpInbox({store});
  const authenticated=c=>Date.now()<sessionDeadline && matches(getCookie(c,sessionName),session);
  const error=(c,message,status)=>c.json({error:message},status);

  app.use("*",async(c,next)=>{
    if(c.req.header("host")!==new URL(origin).host) return error(c,"请求地址与本机工作台不匹配",403);
    if(c.req.path==="/inbox" && c.req.method==="POST") {
      const response=await inbox(c);
      if(response.ok) dispatch.tick();
      return response;
    }
    const incomingOrigin=c.req.header("origin");
    const writing=!["GET","HEAD"].includes(c.req.method);
    if((incomingOrigin && incomingOrigin!==origin) || (writing && incomingOrigin!==origin))
      return error(c,"请从工作台页面发起操作",403);
    await next();
    c.header("Content-Security-Policy",contentPolicy);
    c.header("X-Content-Type-Options","nosniff");
    c.header("Referrer-Policy","no-referrer");
    if(!c.req.path.startsWith("/assets/")) c.header("Cache-Control","no-store");
  });

  app.use("/api/*",async(c,next)=>{
    if(c.req.path!=="/api/login" && !authenticated(c)) return error(c,"登录已失效，请从本机启动入口重新打开",401);
    await next();
  });

  app.post("/api/login",async c=>{
    if(authenticated(c)) return c.json({ok:true});
    const {token}=await json(c);
    if(used || Date.now()>=loginDeadline || !matches(token,login)) return error(c,"启动链接无效或已过期",401);
    used=true;
    sessionDeadline=Date.now()+sessionLifetime*1000;
    setCookie(c,sessionName,session,{httpOnly:true,sameSite:"Strict",path:"/",maxAge:sessionLifetime});
    return c.json({ok:true});
  });

  app.get("/api/board",c=>c.json({...boardData(store),submissions:dispatch.list()}));
  app.get("/api/sessions",c=>c.json({...sessionList(store),submissions:dispatch.list()}));
  app.get("/api/sessions/:id",c=>c.json(sessionDetail(store,c.req.param("id"),c.req.query("messagesBefore"))));
  app.post("/api/routers",async c=>c.json(newRouter(store,await json(c)),201));
  app.get("/api/router-sources",c=>c.json({sources:listRouterSources(store)}));
  app.post("/api/router-sources",async c=>c.json(setRouterSource(store,await json(c))));
  app.post("/api/sessions/:id/actions",async c=>
    c.json(await sessionAction(store,c.req.param("id"),await json(c),{entry,command})));
  app.post("/api/dispatch",async c=>c.json(dispatch.submit(await json(c)),202));
  app.post("/api/dispatch/:id/retry",async c=>{
    if(Object.keys(await json(c)).length) return error(c,"重试仅接受原请求编号",400);
    return c.json(dispatch.retry(c.req.param("id")),202);
  });
  app.get("/api/dispatch/:id",c=>{
    const found=dispatch.get(c.req.param("id"));
    return found ? c.json(found) : error(c,"找不到这次交办",404);
  });
  app.get("/api/tickets/:id",c=>c.json(ticketData(store,c.req.param("id"),{
    historyBefore:c.req.query("historyBefore"),
    messagesBefore:c.req.query("messagesBefore"),
  })));
  app.post("/api/tickets/:id/actions",async c=>{
    const id=c.req.param("id"), input=await json(c);
    if(input.action==="open") {
      if(Object.keys(input).length!==1) return error(c,"打开会话只接受工单编号",400);
      const ticket=store.run("show",{id});
      if(!ticket.session || (!ticket.historyFilePresent && !ticket.hosted)) return error(c,"工单还没有可打开的原会话",409);
      if(ticket.mode==="rpc" && ticket.presence==="online")
        return error(c,"旧版后台 RPC 正在运行。请等待它释放会话，再打开终端。",409);
      if(ticket.presence!=="offline" && !(ticket.presence==="online" && hasTerminal(store,ticket.id)))
        return error(c,"会话仍在使用或占用不明。请回到已有窗口，或等后台释放后再打开",409);
      await openNative({id:ticket.id,entry,home:store.home});
      return c.json({opened:true});
    }
    const result=workbenchAction(store,id,input);
    const ticket=store.run("show",{id});
    if(shouldWakeDispatcher(input.action,ticket)) {
      try {await startDispatcher(process.execPath,store.home);}
      catch {return c.json({result,warning:"操作已保存，后台派工启动失败"});}
    }
    return c.json(result);
  });
  app.get("/api/settings",c=>c.json(settingsData(store,c.req.query("project"))));
  app.post("/api/settings",async c=>c.json(applySettings(store,await json(c))));
  app.post("/api/projects",async c=>{
    const p=await json(c);
    if(Object.keys(p).length!==2 || typeof p.name!=="string" ||
      typeof p.root!=="string" || !isAbsolute(p.root)) return error(c,"请提供项目名称和绝对目录",400);
    const {name,root}=store.run("project",p);
    return c.json({name,root},201);
  });

  app.get("/",()=>new Response(index));
  app.get("/assets/:file",async c=>{
    const name=c.req.param("file");
    if(!/^[A-Za-z0-9_.-]+\.(?:css|js|woff2)$/.test(name)) return c.notFound();
    const file=Bun.file(join(root,"assets",name));
    if(!await file.exists()) return c.notFound();
    return new Response(file,{headers:{"Cache-Control":"public, max-age=31536000, immutable"}});
  });
  app.notFound(c=>error(c,"此页面不存在",404));
  app.onError((failure,c)=>error(c,failure.message||"工作台操作失败",400));

  const connections=new Set();
  function finish(ws,message) {
    if(!connections.delete(ws)) return;
    clearTimeout(ws.data.expire);
    ws.data.controller.abort();
    if(ws.readyState===1) {
      if(message) ws.send(JSON.stringify({type:"error",message}));
      ws.close();
    }
  }
  const server=Bun.serve({hostname:"127.0.0.1",port,maxRequestBodySize:2*1024*1024,
    fetch(req,server) {
      if(req.headers.get("upgrade")?.toLowerCase()!=="websocket") return app.fetch(req);
      const path=new URL(req.url).pathname;
      const route=/^\/api\/tickets\/(T[1-9]\d*)\/terminal$/.exec(path) ||
        /^\/api\/routers\/(R[1-9]\d*)\/terminal$/.exec(path);
      if(!route || req.method!=="GET" || req.headers.get("host")!==new URL(origin).host ||
         req.headers.get("origin")!==origin || Date.now()>=sessionDeadline ||
         !matches(new Bun.CookieMap(req.headers.get("cookie") || "").get(sessionName),session))
        return new Response(null,{status:403});
      if(!server.upgrade(req,{data:{id:route[1],controller:new AbortController()}}))
        return new Response(null,{status:400});
    },
    websocket:{
      maxPayloadLength:131072,backpressureLimit:8*1024*1024,closeOnBackpressureLimit:true,
      open(ws) {
        connections.add(ws);
        ws.data.expire=setTimeout(()=>finish(ws,"登录已失效"),Math.max(0,sessionDeadline-Date.now()));
        linkTerminal({store,entry,id:ws.data.id,signal:ws.data.controller.signal,
          receive:frame=>{
            if(frame.type==="snapshot" && ws.data.id.startsWith("R")) rememberRouter(store,ws.data.id);
            if(ws.send(JSON.stringify(frame))===0) finish(ws);
          },
          closed:message=>finish(ws,message),
        }).then(send=>{ws.data.send=send;},e=>finish(ws,e.message));
      },
      message(ws,data) {
        if(Date.now()>=sessionDeadline) return finish(ws,"登录已失效");
        try {ws.data.send?.(JSON.parse(data));}
        catch {finish(ws,"终端请求失败，请重新连接");}
      },
      close(ws) {finish(ws);},
    },
  });
  origin="http://127.0.0.1:"+server.port;
  try {store.checkLostWorkers();await dispatch.start();}
  catch(failure) {server.stop(true);throw failure;}
  return {
    origin,
    url:origin+"/#token="+login,
    async close() {
      for(const ws of connections) finish(ws);
      server.stop(true);
      await dispatch.close();
    },
  };
}
