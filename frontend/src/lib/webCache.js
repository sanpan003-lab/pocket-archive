// Read-only offline copy for the WEB / home-screen app (2.15.0). The Android app has its own encrypted database; this is
// the lighter version for Safari and other browsers: every successful note read is remembered (IndexedDB), and with no
// network the app shows the last-synced notes, read-only. Nothing from the Vault, accounts, push or the Hey Pocket
// archive is ever stored here (see cacheable()). It lives in the browser's own storage and is wiped on sign-out.
import { isNative } from './platform';
import { cacheable } from './webCachePolicy';
export { cacheable };

const DB = 'pa-web-cache';
const STORE = 'r';
const MAX_ENTRIES = 400;


let dbp = null;
function open() {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('no storage'));
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbp = null; reject(req.error); };
    });
  }
  return dbp;
}
const run = (mode, fn) => open().then(db => new Promise((resolve, reject) => {
  const tx = db.transaction(STORE, mode);
  const out = fn(tx.objectStore(STORE));
  tx.oncomplete = () => resolve(out?.result);
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error);
}));

function who() { try { return JSON.parse(localStorage.getItem('pa_user') || 'null')?.id || ''; } catch { return ''; } }
export function keyFor(config) {
  const params = config.params ? JSON.stringify(Object.keys(config.params).sort().map(k => [k, config.params[k]])) : '';
  return `${who()}|${config.url}|${params}`;
}

let writes = 0;
export async function remember(config, data) {
  if (isNative || !who()) return;
  try {
    await run('readwrite', s => s.put({ data, at: Date.now() }, keyFor(config)));
    if (++writes % 40 === 0) prune().catch(() => {});
  } catch { /* storage full or blocked: nothing is lost, it just isn't cached */ }
}
export async function recall(config) {
  if (isNative || !who()) return null;
  try { return (await run('readonly', s => s.get(keyFor(config)))) || null; } catch { return null; }
}
async function prune() {
  const keys = await run('readonly', s => s.getAllKeys());
  if (keys.length <= MAX_ENTRIES) return;
  const rows = await run('readonly', s => s.getAll());
  const order = keys.map((k, i) => [k, rows[i]?.at || 0]).sort((a, b) => a[1] - b[1]).slice(0, keys.length - MAX_ENTRIES);
  await run('readwrite', s => { order.forEach(([k]) => s.delete(k)); });
}
/** Sign-out / revoked: forget everything */
export async function clearWebCache() {
  try { await run('readwrite', s => s.clear()); } catch { /* ignore */ }
  setOffline(null);
}

// ── "Offline — showing the last synced notes" status for the banner ────────────────────────────────────────────────
let offlineSince = null; // ms of the OLDEST cached answer shown while offline, or null when online
const listeners = new Set();
export const getOffline = () => offlineSince;
export function subscribeOffline(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function setOffline(at) { offlineSince = at; listeners.forEach(fn => { try { fn(at); } catch { /* ignore */ } }); }

/** Install on the axios instance (web only) */
export function installWebCache(http) {
  if (isNative) return;
  http.interceptors.response.use(
    response => {
      const c = response.config || {};
      if (offlineSince) setOffline(null); // a real answer: we are back online
      if ((c.method || 'get') === 'get' && cacheable(c.url) && !c.responseType && response.status === 200) remember(c, response.data);
      return response;
    },
    async error => {
      const c = error.config || {};
      if (error.response || error.code === 'ERR_CANCELED') return Promise.reject(error);
      const isGet = (c.method || 'get') === 'get';
      if (isGet && cacheable(c.url) && !c.responseType) {
        const hit = await recall(c);
        if (hit) {
          setOffline(Math.max(offlineSince || 0, hit.at));
          return { data: hit.data, status: 200, statusText: 'OK (offline copy)', headers: { 'x-offline-copy': '1' }, config: c, request: {} };
        }
      }
      if (!isGet && typeof navigator !== 'undefined' && navigator.onLine === false) {
        error.message = 'You’re offline — this is a read-only copy until you’re back online.';
        error.offlineReadOnly = true;
      }
      return Promise.reject(error);
    },
  );
}
