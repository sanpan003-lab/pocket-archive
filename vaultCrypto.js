'use strict';
// Vault encryption (2.14.0): AES-256-GCM with a random 96-bit IV per blob and the auth tag stored with it,
// one master key file (CONFIG_DIR/vault.key, 0600) and a per-user data key derived with HKDF(master, userId).
//
// Blob layout:  [version 1 byte = 1][iv 12][tag 16][ciphertext]
// AAD binds a blob to its purpose, its owner and its name, so blobs can't be swapped between users or files.
//
// The master key is never logged and never leaves this module except as derived per-user keys held in memory.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const VERSION = 1;
const HKDF_SALT = Buffer.from('pocket-archive-vault-v1');

class VaultKeyMissingError extends Error {
  constructor() {
    super('vault.key is missing but vault data exists: refusing to create a new key (it would make the vault unreadable)');
    this.name = 'VaultKeyMissingError';
    this.code = 'VAULT_KEY_MISSING';
  }
}

const keyFile = configDir => path.join(configDir, 'vault.key');

/**
 * The master key. Created on first start (mode 0600, never overwriting a file) — unless vault data already exists,
 * in which case a missing key is an emergency (restore it from the backup), not something to paper over.
 */
function loadMasterKey(configDir, { dataExists = false } = {}) {
  const file = keyFile(configDir);
  if (fs.existsSync(file)) {
    const hex = fs.readFileSync(file, 'utf8').trim();
    if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('vault.key is not a 256-bit hex key');
    return Buffer.from(hex, 'hex');
  }
  if (dataExists) throw new VaultKeyMissingError();
  fs.mkdirSync(configDir, { recursive: true });
  const key = crypto.randomBytes(32);
  fs.writeFileSync(file, `${key.toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
  try { fs.chmodSync(file, 0o600); } catch { /* not supported on this file system */ }
  return key;
}

/** Per-user data key: HKDF-SHA256(master, salt, "user:<id>") */
function deriveUserKey(master, userId) {
  if (!Buffer.isBuffer(master) || master.length !== 32) throw new Error('bad master key');
  if (!userId || typeof userId !== 'string') throw new Error('userId required');
  return Buffer.from(crypto.hkdfSync('sha256', master, HKDF_SALT, Buffer.from(`user:${userId}`), 32));
}

function seal(key, plaintext, aad) {
  const iv = crypto.randomBytes(12); // unique per blob
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(aad)));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ct]);
}

/** Throws when the blob was modified, belongs to another user/name, or the key is wrong */
function open(key, blob, aad) {
  if (!Buffer.isBuffer(blob) || blob.length < 1 + 12 + 16 || blob[0] !== VERSION) throw new Error('not a vault blob');
  const iv = blob.subarray(1, 13);
  const tag = blob.subarray(13, 29);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(String(aad)));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(blob.subarray(29)), decipher.final()]);
}

const aad = {
  meta: userId => `vault:meta:${userId}`,
  file: (userId, name) => `vault:file:${userId}:${name}`,
  audit: userId => `vault:audit:${userId}`,
};

const randomName = () => crypto.randomBytes(16).toString('hex');

module.exports = { VaultKeyMissingError, loadMasterKey, deriveUserKey, seal, open, aad, randomName, keyFile };
