import {randomBytes, timingSafeEqual} from "node:crypto";
import {isAbsolute, join, resolve} from "node:path";
import {Hono} from "hono";
import {getCookie, setCookie} from "hono/cookie";
import {openWorkerTerminal} from "./desktop.mjs";
import {shouldWakeDispatcher, startDispatcher} from "./start-dispatcher.mjs";
import {applySettings, boardData, settingsData, ticketData, workbenchAction} from "./workbench-data.mjs";
import {createWebDispatch} from "./web-dispatch.mjs";

const sessionLifetime=12*60*60;
const contentPolicy=[
  "default-src 'self'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
  "object-src 'none'", "img-src 'self'",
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
  const dispatch=createWebDispatch({store,command,entry});
  const authenticated=c=>Date.now()<sessionDeadline && matches(getCookie(c,sessionName),session);
  const error=(c,message,status)=>c.json({error:message},status);

  app.use("*",async(c,next)=>{
    if(c.req.header("host")!==new URL(origin).host) return error(c,"请求地址与本机工作台不匹配",403);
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
  app.post("/api/dispatch",async c=>c.json(dispatch.submit(await json(c)),202));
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
      if(!ticket.session || !ticket.historyFilePresent) return error(c,"工单还没有可打开的原会话",409);
      if(ticket.presence!=="offline") return error(c,"会话仍在使用或占用不明。请回到已有窗口，或等后台释放后再打开",409);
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

  const server=Bun.serve({hostname:"127.0.0.1",port,fetch:app.fetch,maxRequestBodySize:2*1024*1024});
  origin="http://127.0.0.1:"+server.port;
  try {await dispatch.start();}
  catch(failure) {server.stop(true);throw failure;}
  return {
    origin,
    url:origin+"/#token="+login,
    async close() {
      server.stop(true);
      await dispatch.close();
    },
  };
}
