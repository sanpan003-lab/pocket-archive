'use strict';
// The AI call layer's guard (2.14.0): Vault data (passports, IDs, insurance cards…) NEVER goes to Claude or Gemini.
// Every function that calls an AI SDK starts with aiGate.assertNotVault(<what it was given>). It checks the item's
// SOURCE (source === 'vault' / vault === true / kind 'vault') and any file path under a _vault folder — not the UI.
// vault.test.js also fails the build if an AI call site has no guard, or if an AI module imports the vault.

class VaultBlockedError extends Error {
  constructor(what) {
    super(`Vault data is never sent to AI (${what})`);
    this.name = 'VaultBlockedError';
    this.code = 'VAULT_BLOCKED';
  }
}

const VAULT_PATH = /(^|[\\/])_vault([\\/]|$)/i;

function check(value, depth, seen) {
  if (value == null || depth > 4) return;
  if (typeof value === 'string') {
    if (VAULT_PATH.test(value) || /^vault:/i.test(value)) throw new VaultBlockedError('a path or id inside the vault');
    return;
  }
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
    if (value.vaultSource === true) throw new VaultBlockedError('vault bytes');
    return;
  }
  if (typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (value.source === 'vault' || value.vault === true || value.kind === 'vault' || value.type === 'vault' || value.vaultSource === true) throw new VaultBlockedError('an item from the vault');
  const list = Array.isArray(value) ? value : Object.values(value);
  for (const v of list.slice(0, 200)) check(v, depth + 1, seen);
}

/** Throws VaultBlockedError if any argument is (or contains) vault data. Call it first in every AI-calling function. */
function assertNotVault(...things) {
  const seen = new WeakSet();
  for (const t of things) check(t, 0, seen);
}

/** Mark bytes read from the vault so they can't be passed on to anything that checks (belt and braces) */
function markVault(buf) {
  if (buf && typeof buf === 'object') Object.defineProperty(buf, 'vaultSource', { value: true, enumerable: false });
  return buf;
}

module.exports = { VaultBlockedError, assertNotVault, markVault };
