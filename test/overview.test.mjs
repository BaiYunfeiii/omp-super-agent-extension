import {expect,test} from "bun:test";
import {format,panelLines,phaseLabel} from "../src/commands.mjs";

const ticket=(id,phase="open",extra={})=>({
  id,phase,project:"layout",presence:"offline",goal:"布局",rev:3,mandate:"只读",
  hint:"查看工单",pending:[],feedback:[],dir:"work",...extra,
});
const late=ticket("T1","accepted",{
  delivery:null,reason:"写入授权已撤销，请核对后明确继续",
  feedback:[{id:"a",text:"旧版",addressedBy:"V3"},{id:"b",text:"横屏"},{id:"c",text:"竖屏"}],
});

test("delegated work shows dispatch progress and worker checkpoints",()=>{
  const queued=ticket("T1","working",{delegation:{requestId:"request"},pending:[{state:"queued"}]});
  expect(panelLines([queued])[0]).toContain("排队");
  expect(panelLines([{...queued,presence:"starting"}])[0]).toContain("启动中");
  expect(panelLines([{...queued,pending:[{state:"running"}],presence:"online",checkpoint:"确认兼容范围"}])[0])
    .toContain("确认兼容范围");
});

test("list, detail and widget show the same remaining count after reason changes",()=>{
  const label="历史已验收 · 2 条反馈待处理";
  for(const output of [format([late]),format(late),panelLines([late])[0]]) {
    expect(output).toContain(label);
  }
  expect(format(late)).not.toContain("待处理反馈 a");
  expect(format([late])).toContain("/osa reopen T1");
  expect(format([late])).not.toContain("横屏");
});

test("withdrawn evidence is not feedback; retained acceptance displays its actual version",()=>{
  const t={...late,feedback:[],reason:""};
  expect(phaseLabel(t)).toBe("历史已验收 · 当前无交付，需核对");
  expect(format([t])).not.toContain("反馈");
  const accepted=ticket("T2","accepted",{delivery:{version:"V3"}});
  expect(phaseLabel(accepted)).toBe("已验收 · V3");
  expect(format([accepted])).not.toContain("待处理");
  expect(phaseLabel({...late,phase:"paused"})).toBe("已暂停");
});

test("nine rows keep urgent work first, surface archived decisions and preserve raw ordering",()=>{
  const rows=[ticket("T9"),ticket("T8","waiting"),ticket("T7","review"),ticket("T6"),
    ticket("T5","check"),ticket("T4","paused"),ticket("T3"),ticket("T2"),late];
  const original=JSON.stringify(rows);
  const ids=lines=>lines.map(line=>line.split(" ")[0]);
  const expected=["T8","T7","T5","T4","T1","T9","T6","T3","T2"];
  expect(ids(format(rows).split("\n"))).toEqual(expected);
  expect(ids(panelLines(rows))).toEqual(expected.slice(0,6));
  expect(JSON.stringify(rows)).toBe(original);
});

test("overflow counts only hidden follow-ups and changes even if the six rows stay identical",()=>{
  const visible=Array.from({length:6},(_,i)=>ticket("W"+i,"waiting"));
  const first=panelLines([...visible,late,ticket("normal")]);
  const second=panelLines([...visible,late,ticket("check","check")]);
  expect(first.slice(0,6)).toEqual(second.slice(0,6));
  expect(first[6]).toBe("另有 1 项待跟进，见 /osa list");
  expect(second[6]).toBe("另有 2 项待跟进，见 /osa list");
  expect(panelLines([...visible,ticket("normal")])).toHaveLength(6);
});

test("long project names and multiline goals retain visible labels and ownership warnings",()=>{
  for(const presence of ["unknown","stopping"]) {
    const t={...late,presence,project:"长".repeat(80),goal:"第一行\n第二行",hint:"先核对占用"};
    expect(panelLines([t])[0]).toStartWith("T1 · 历史已验收 · 2 条反馈待处理");
    expect(format([t])).not.toContain("\n");
    expect(format([t])).toContain("先核对占用");
    expect(format(t)).toContain("先核对占用");
  }
});
