import {requireThat as must} from "./common.mjs";
import {createRouter,routerSession} from "./routers.mjs";

function current({db}) {
  return db.query("SELECT value FROM session_preferences WHERE key='mainRouter'").get()?.value;
}

function select(store,id) {
  must(!routerSession(store,id).project,"只有管理全部项目的 Router 可以设为主 Router");
  must(!store.db.query("SELECT archived FROM session_labels WHERE id=?").get(id)?.archived,"请先取消归档");
  store.db.query("INSERT OR REPLACE INTO session_preferences VALUES ('mainRouter',?)").run(id);
  return id;
}

export function mainRouterId(store) {
  const existing=current(store);
  if(existing) return existing;
  return store.db.transaction(()=>{
    const saved=current(store);
    if(saved) return saved;
    // Upgrade only an unambiguous, active, cross-project match. The displayed
    // name may differ from the original name after a user rename.
    const candidates=store.db.query(`SELECT 'R'||r.number AS id FROM routers r
      LEFT JOIN session_labels l ON l.id='R'||r.number
      WHERE r.project='' AND COALESCE(l.archived,0)=0 AND COALESCE(l.name,r.name)='主 Router'
      LIMIT 2`).all();
    const router=candidates.length===1 ? candidates[0] : createRouter(store,{name:"主 Router",project:""});
    return select(store,router.id);
  }).immediate();
}

export function makeMain(store,id) {
  return store.db.transaction(()=>select(store,id)).immediate();
}
