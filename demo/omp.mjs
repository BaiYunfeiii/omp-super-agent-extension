// Isolated fixture launcher. Allow the OMP fetch client to reach only this run's local model.
import {join} from "node:path";
import {pathToFileURL} from "node:url";
const origin=process.env.OSA_DEMO_ORIGIN;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin??"")) throw Error("Use demo/start.ps1");
const send=globalThis.fetch;
globalThis.fetch=(input,init)=>{
  if(new URL(input.url??input).origin!==origin) throw Error("Demo requires the local fixture model");
  return send(input,{...init,redirect:"error"});
};
const cli=join(import.meta.dir,"../.runtime/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js");
process.argv[1]=cli;
const {runCli}=await import(pathToFileURL(cli).href);
await runCli(process.argv.slice(2));
