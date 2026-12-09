import { expect,test } from "bun:test";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openWorkerTerminal } from "../src/desktop.mjs";

const helper=fileURLToPath(new URL("../bin/osa-notice.ps1",import.meta.url));
const entry=fileURLToPath(new URL("../bin/osa.mjs",import.meta.url));

test.skipIf(process.platform!=="win32")("desktop activation opens the original ticket in a new visible console",()=>{
  const ticket={
    action:"open",id:"T17",executable:process.execPath,entry,home:tmpdir(),
    omp:join(tmpdir(),"synthetic ; ' $ OMP cli.js"),
  };
  const command=`
function Start-Process {
    param($FilePath, $WindowStyle, $ArgumentList)
    $source = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($ArgumentList[-1]))
    $tag = [regex]::Match($source, "FromBase64String\\('([A-Za-z0-9+/=]+)'\\)")
    if (!$tag.Success) { throw 'Missing encoded ticket.' }
    $json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($tag.Groups[1].Value))
    [Console]::WriteLine((@{ style = $WindowStyle; source = $source; data = ConvertFrom-Json $json } | ConvertTo-Json -Compress))
}
& $env:OSA_TEST_HELPER
`;
  const response=spawnSync("pwsh.exe",["-NoLogo","-NoProfile","-NonInteractive","-EncodedCommand",
    Buffer.from(command,"utf16le").toString("base64")],{
    windowsHide:true,encoding:"utf8",timeout:15000,
    env:{...process.env,OSA_TEST_HELPER:helper,
      OSA_DESKTOP_PAYLOAD:Buffer.from(JSON.stringify(ticket),"utf8").toString("base64")},
  });
  expect(response.stderr).toBe("");
  expect(response.status).toBe(0);
  const [payload,ack]=response.stdout.trim().split(/\r?\n/);
  const activation=JSON.parse(payload);
  expect(ack).toBe("OSA_DESKTOP_READY");
  expect(activation.style).toBe("Normal");
  expect(activation.data).toEqual(ticket);
  expect(activation.source).toContain("& $job.executable $job.entry 'worker' $job.id");
  expect(activation.source).not.toContain(ticket.omp);
  expect(()=>openWorkerTerminal({id:"T17;other",entry,home:ticket.home})).toThrow("无效工单号");
});
