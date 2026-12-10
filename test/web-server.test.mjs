import {expect,test} from "bun:test";
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {basename,dirname,join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {openStore} from "../src/store.mjs";
import {startWorkbench} from "../src/web-server.mjs";
import {connect} from "node:net";

function upgrade(origin,headers) {
  const url=new URL(origin);
  return new Promise((resolve,reject)=>{
    const socket=connect(Number(url.port),url.hostname,()=>{
      socket.write(["GET /api/tickets/T1/terminal HTTP/1.1","Connection: Upgrade","Upgrade: websocket",
        "Sec-WebSocket-Version: 13","Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        ...Object.entries({Host:url.host,...headers}).map(([key,value])=>key+": "+value),"",""].join("\r\n"));
    });
    socket.once("error",reject);
    socket.once("data",bytes=>{socket.destroy();resolve(Number(bytes.toString().split(" ")[1]));});
  });
}

test("server checks local host, origin and browser session before applying an operation",async ()=>{
  const temp=resolve(tmpdir()), root=mkdtempSync(join(temp,"osa-web-server-"));
  const assets=join(root,"web"), project=join(root,"project");
  mkdirSync(assets);mkdirSync(project);
  writeFileSync(join(assets,"index.html"),"<!doctype html><title>workbench</title>");
  const store=openStore(join(root,"state"));
  let app;
  try {
    app=await startWorkbench({store,assets,command:[process.execPath],entry:resolve("bin/osa.mjs")});
    const request=(path,init={})=>fetch(app.origin+path,init);
    const headers={Origin:app.origin,"Content-Type":"application/json"};
    const body=JSON.stringify({token:new URLSearchParams(new URL(app.url).hash.slice(1)).get("token")});
    const doc=await request("/");
    expect(doc.status).toBe(200);
    expect(doc.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect((await request("/api/board")).status).toBe(401);
    expect((await request("/api/login",{method:"POST",headers:{...headers,Origin:"http://localhost:5001"},body})).status).toBe(403);
    const login=await request("/api/login",{method:"POST",headers,body});
    expect(login.status).toBe(200);
    const cookie=login.headers.get("Set-Cookie");
    expect(cookie.toLowerCase()).toContain("httponly");
    expect(cookie.toLowerCase()).toContain("samesite=strict");
    expect((await request("/api/login",{method:"POST",headers,body})).status).toBe(401);
    const auth={...headers,Cookie:cookie.split(";")[0]};
    expect(await upgrade(app.origin,{Cookie:auth.Cookie})).toBe(403);
    expect(await upgrade(app.origin,{Origin:app.origin})).toBe(403);
    expect(await upgrade(app.origin,{...auth,Origin:"https://example.org"})).toBe(403);
    expect(await upgrade(app.origin,{...auth,Host:"example.org"})).toBe(403);
    expect(await upgrade(app.origin,auth)).toBe(101);
    const register=await request("/api/projects",{
      method:"POST",headers:auth,body:JSON.stringify({name:"fixture",root:project}),
    });
    expect(register.status).toBe(201);
    expect((await (await request("/api/board",{headers:auth})).json()).projects[0].name).toBe("fixture");
    const {id}=store.run("create",{project:"fixture",goal:"review"});
    const pause=JSON.stringify({action:"pause"});
    expect((await request("/api/tickets/"+id+"/actions",{
      method:"POST",headers:{...auth,Origin:"http://localhost:5001"},body:pause,
    })).status).toBe(403);
    expect(store.get(id).phase).toBe("open");
    expect((await request("/api/tickets/"+id+"/actions",{method:"POST",headers:auth,body:pause})).status).toBe(200);
    expect(store.get(id).phase).toBe("paused");
  } finally {
    await app?.close();
    store.close();
    if(dirname(root)===temp && basename(root).startsWith("osa-web-server-"))
      rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
});
