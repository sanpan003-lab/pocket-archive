import { offlineStore } from './offline/native';

// The Vault's offline copy lives in the phone's encrypted database (SQLCipher; key in the Android Keystore, behind the
// app lock). Pictures are stored as base64 INSIDE that database — never as plain files, never in the gallery or the cache
// folder — and only decoded in memory. It opens behind the same fingerprint prompt (Vault.authenticate).
/** No connection: the request never got an answer, or the app's offline layer answered "needs a connection" */
export const isOfflineError = err => !err?.response || err?.code === 'ERR_OFFLINE' || err?.response?.data?.offline === true;

const KEY = '__vault';
const FILE = id => `__vaultfile:${id}`;

export async function saveSnapshot(snapshot) {
  const store = await offlineStore();
  await store?.putKv({ key: KEY, value: { at: Date.now(), ...snapshot } });
}

export async function loadSnapshot() {
  const store = await offlineStore();
  const r = await store?.getKv({ key: KEY }).catch(() => null);
  return r?.value || null;
}

const toBase64 = blob => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
  fr.onerror = () => reject(fr.error);
  fr.readAsDataURL(blob);
});

export async function cacheFile(id, blob) {
  const store = await offlineStore();
  await store?.putKv({ key: FILE(id), value: { mime: blob.type || 'image/jpeg', b64: await toBase64(blob) } });
}

export async function cachedFile(id) {
  const store = await offlineStore();
  const r = await store?.getKv({ key: FILE(id) }).catch(() => null);
  if (!r?.value?.b64) return null;
  const bytes = Uint8Array.from(atob(r.value.b64), c => c.charCodeAt(0));
  return new Blob([bytes], { type: r.value.mime });
}

export async function hasCachedFile(id) {
  const store = await offlineStore();
  const r = await store?.getKv({ key: FILE(id) }).catch(() => null);
  return !!r?.value?.b64;
}
