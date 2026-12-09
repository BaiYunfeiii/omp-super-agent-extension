import { useEffect, useState } from "react";

export async function api(path, {body, signal} = {}) {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    headers: body === undefined ? {Accept:"application/json"} : {
      Accept:"application/json", "Content-Type":"application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  let result;
  try { result = await response.json(); }
  catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error("工作台返回了无法读取的结果");
  }
  if (!response.ok) {
    const error = new Error(result?.error || "请求失败");
    error.status = response.status;
    throw error;
  }
  return result;
}

export function useResource(path, {interval = 0} = {}) {
  const [state, setState] = useState({});
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let timer;
    async function refresh() {
      try {
        const data = await api(path, {signal:controller.signal});
        if (!controller.signal.aborted) setState({path,data,error:null});
      } catch (error) {
        if (!controller.signal.aborted) {
          setState(previous => ({path,data:previous.path === path ? previous.data : undefined,error}));
        }
      } finally {
        if (interval && !controller.signal.aborted) timer = setTimeout(refresh,interval);
      }
    }
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path,interval,revision]);
  const current = state.path === path ? state : {};
  return {...current,loading:!!path && current.data === undefined && !current.error,
    reload:()=>setRevision(value=>value+1)};
}

export const pathId = value => encodeURIComponent(value);
