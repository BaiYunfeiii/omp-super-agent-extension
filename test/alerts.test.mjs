import {expect, test} from "bun:test";
import {createFeedbackAlerts} from "../src/alerts.mjs";

function ticket(ids, notify="important", id="T1") {
  return {id,phase:"accepted",delivery:null,reason:"已撤下",effective:{notify},
    feedback:ids.map(id=>({id,text:"私聊原文"}))};
}

test("B004 two equal texts with different IDs alert separately, never once per poll",()=>{
  const alerts=createFeedbackAlerts();
  const t=ticket(["a"]);
  expect(alerts([t])).toEqual(["T1 验收后有 1 条新反馈，请查看 /osa show T1"]);
  expect(alerts([{...t,rev:9,reason:"原因有变化"}])).toEqual([]);
  expect(alerts([ticket(["a","b"])])).toEqual(["T1 验收后有 1 条新反馈，请查看 /osa show T1"]);
  expect(alerts([ticket(["b","a"])])).toEqual([]);
});

test("B004 coalesces eligible tickets, hides private text, skips handled items and does not mutate state",()=>{
  const alerts=createFeedbackAlerts();
  const rows=[ticket(["a","b"],"progress"),ticket(["a","b"],"important","T2"),ticket(["c"],"blocked","T3")];
  rows[0].feedback[0].addressedBy="V3";
  const original=structuredClone(rows);
  expect(alerts(rows)).toEqual(["2 张工单 验收后有 3 条新反馈，请查看 /osa list"]);
  expect(alerts(rows)).toEqual([]);
  expect(rows).toEqual(original);
});

test("B004 blocked is silent; enabling surfaces only previously unnotified outstanding feedback",()=>{
  const alerts=createFeedbackAlerts();
  expect(alerts([ticket(["a"],"blocked")])).toEqual([]);
  expect(alerts([ticket(["a"],"progress")])).toHaveLength(1);
  expect(alerts([ticket(["a","b"],"blocked")])).toEqual([]);
  expect(alerts([ticket(["a","b"])])).toEqual(["T1 验收后有 1 条新反馈，请查看 /osa show T1"]);
});

test("B004 ordinary deliveries, other withdrawals and reopened work are silent. Each new Router reminds once",()=>{
  const alerts=createFeedbackAlerts(), t=ticket(["a"]);
  expect(alerts([{...t,delivery:{version:"V1"}}])).toEqual([]);
  expect(alerts([ticket([])])).toEqual([]);
  expect(alerts([{...t,phase:"paused"}])).toEqual([]);
  expect(alerts([t])).toHaveLength(1);
  expect(alerts([t])).toEqual([]);
  expect(createFeedbackAlerts()([t])).toHaveLength(1);
  expect(alerts([])).toEqual([]);
  expect(alerts([t])).toHaveLength(1);
});
