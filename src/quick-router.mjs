import {openStore} from "./store.mjs";
import {drainWebQueue} from "./web-dispatch.mjs";

const [entry,...command]=process.argv.slice(2);
const store=openStore();
try {
  await drainWebQueue({store,entry,command});
} finally {
  store.close();
}
