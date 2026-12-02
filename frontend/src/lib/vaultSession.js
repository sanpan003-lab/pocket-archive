// The Vault's short-lived unlock token (5 min, issued by the server after a fingerprint / password check).
// Memory only: never localStorage, never a cookie, gone on reload. Vault screens call lockVault() when they close.
let token = null;
let expiresAt = 0;
const listeners = new Set();

export const vaultToken = () => (token && Date.now() < expiresAt ? token : null);
export const vaultUnlockedUntil = () => (vaultToken() ? expiresAt : 0);

export function setVaultToken(value, expiresIso) {
  token = value;
  expiresAt = Date.parse(expiresIso) || Date.now() + 5 * 60 * 1000;
  listeners.forEach(fn => fn(true));
}

export function clearVaultToken() {
  const had = !!token;
  token = null;
  expiresAt = 0;
  if (had) listeners.forEach(fn => fn(false));
}

export const onVaultLockChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
