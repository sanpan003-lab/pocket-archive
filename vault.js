'use strict';
// VAULT (2.14.0): passports, IDs, insurance cards… — encrypted at rest, behind login + a biometric-proved (app) or
// password-proved (web) "unlock" token. Read docs/vault.md.
//
//   ARCHIVE/users/<id>/_vault/vault.json.enc   all metadata, one AES-256-GCM blob
//   ARCHIVE/users/<id>/_vault/<random>.bin     each file (scan, photo, PDF), encrypted; the name says nothing
//   ARCHIVE/users/<id>/_vault/audit.enc        activity log, one sealed line per event
//   CONFIG_DIR/vault.key                       master key (0600). Per-user keys: HKDF(master, userId)
//   CONFIG_DIR/vault-devices.json              biometric public keys of enrolled phones (public keys only)
//   CONFIG_DIR/vault-shares.json               who may read which document (ids only, no content)
//
// Rules this module keeps: nothing here is ever passed to the AI layer (see aiGate.js), search, the widget, the watch,
// Quick Capture, calendars or the live-event stream (which only gets {type:'vault'}), and nothing is ever logged
// that contains document content. Device tokens and the capture-only token never open it on their own.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const vc = require('./vaultCrypto');
const { markVault } = require('./aiGate');

const UNLOCK_MS = 5 * 60 * 1000;
const EXPORT_MS = 60 * 1000;
const CHALLENGE_MS = 60 * 1000;
const MAX_FILE = 15 * 1024 * 1024;
const MAX_DOCS = 500;
const MAX_FILES_PER_DOC = 10;
const DEFAULT_PEOPLE = ['Me', 'Minal', 'Riyaan', 'Mom', 'Dad'];
const TYPES = ['passport', 'drivers_license', 'state_id', 'insurance_card', 'ssn_card', 'birth_certificate', 'vehicle_registration', 'other'];
const MIME_OK = /^(image\/(jpeg|png|webp)|application\/pdf)$/;

const cap = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
const isoDate = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const newId = prefix => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJsonAtomic(file, data, mode = 0o600) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode });
  fs.renameSync(tmp, file);
}

function createVault({ archivePath, configDir, users, passkeys = null, publish = () => {}, logger = console, now = () => Date.now() }) {
  const usersDir = path.join(archivePath, 'users');
  const devicesFile = path.join(configDir, 'vault-devices.json');
  const sharesFile = path.join(configDir, 'vault-shares.json');
  const vaultDir = userId => path.join(usersDir, userId, '_vault');

  // ── Master key and the "key is missing" emergency ────────────────────────
  const anyVaultData = () => {
    try { return fs.readdirSync(usersDir).some(id => fs.existsSync(vaultDir(id))); } catch { return false; }
  };
  const state = { master: null, blocked: false, blockedReason: null };
  function init() {
    try {
      state.master = vc.loadMasterKey(configDir, { dataExists: anyVaultData() });
      state.blocked = false;
    } catch (err) {
      state.master = null;
      state.blocked = true;
      state.blockedReason = err.code === 'VAULT_KEY_MISSING' ? 'vault.key is missing' : err.message;
      logger.error(`[vault] ⚠  Vault is OFF: ${state.blockedReason}. Existing vault data is untouched; restore vault.key (see docs/vault.md).`);
    }
  }
  init();
  const keyOf = userId => vc.deriveUserKey(state.master, userId);

  // ── Per-user storage ─────────────────────────────────────────────────────
  const queues = new Map(); // userId → promise chain (writes are serialized)
  const enqueue = (userId, fn) => {
    const prev = queues.get(userId) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    queues.set(userId, next);
    return next;
  };

  const metaFile = userId => path.join(vaultDir(userId), 'vault.json.enc');
  const fileOf = (userId, name) => path.join(vaultDir(userId), `${name}.bin`);
  const emptyMeta = () => ({ version: 1, people: DEFAULT_PEOPLE.map((name, i) => ({ id: i === 0 ? 'p_me' : newId('p'), name })), docs: [] });

  function readMeta(userId) {
    const file = metaFile(userId);
    if (!fs.existsSync(file)) return emptyMeta();
    return JSON.parse(vc.open(keyOf(userId), fs.readFileSync(file), vc.aad.meta(userId)).toString('utf8'));
  }
  function writeMeta(userId, meta) {
    fs.mkdirSync(vaultDir(userId), { recursive: true, mode: 0o700 });
    const blob = vc.seal(keyOf(userId), Buffer.from(JSON.stringify(meta)), vc.aad.meta(userId));
    const file = metaFile(userId);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, blob, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  /** Read-modify-write under the user's lock */
  const mutate = (userId, fn) => enqueue(userId, () => {
    const meta = readMeta(userId);
    const result = fn(meta);
    writeMeta(userId, meta);
    return result;
  });

  function putFile(userId, buf) {
    const name = vc.randomName();
    fs.mkdirSync(vaultDir(userId), { recursive: true, mode: 0o700 });
    fs.writeFileSync(fileOf(userId, name), vc.seal(keyOf(userId), buf, vc.aad.file(userId, name)), { mode: 0o600 });
    return name;
  }
  const getFile = (userId, name) => {
    if (!/^[0-9a-f]{32}$/.test(name)) throw new Error('bad file id');
    return markVault(vc.open(keyOf(userId), fs.readFileSync(fileOf(userId, name)), vc.aad.file(userId, name)));
  };
  const deleteFile = (userId, name) => { try { fs.unlinkSync(fileOf(userId, name)); } catch { /* already gone */ } };

  // ── Activity log (sealed line per event; ids only, never document content) ──
  const auditFile = userId => path.join(vaultDir(userId), 'audit.enc');
  function audit(userId, action, req, extra = {}) {
    try {
      const entry = {
        at: new Date(now()).toISOString(), action,
        device: req?.device ? (req.device.name || 'Phone') : (req?.session ? 'Web' : 'System'),
        ...extra, // a caller can name another source (e.g. "Shared access") — someone else's phone is not this user's device
      };
      fs.mkdirSync(vaultDir(userId), { recursive: true, mode: 0o700 });
      const line = vc.seal(keyOf(userId), Buffer.from(JSON.stringify(entry)), vc.aad.audit(userId)).toString('base64');
      fs.appendFileSync(auditFile(userId), `${line}\n`, { mode: 0o600 });
    } catch (err) { logger.warn(`[vault] audit write failed: ${err.message}`); }
  }
  function readAudit(userId, limit = 300) {
    let lines;
    try { lines = fs.readFileSync(auditFile(userId), 'utf8').split('\n').filter(Boolean); } catch { return []; }
    const out = [];
    for (const l of lines.slice(-limit)) {
      try { out.push(JSON.parse(vc.open(keyOf(userId), Buffer.from(l, 'base64'), vc.aad.audit(userId)).toString('utf8'))); } catch { /* skip a damaged line */ }
    }
    return out.reverse();
  }

  // ── Cross-user indexes (public keys and ids only) ────────────────────────
  const readDevices = () => readJson(devicesFile, {});
  const writeDevices = d => writeJsonAtomic(devicesFile, d);
  const readShares = () => readJson(sharesFile, {});
  const writeShares = s => writeJsonAtomic(sharesFile, s);
  const sharedWith = userId => readShares()[userId] || [];

  // ── Unlock: tokens, challenges, limits ───────────────────────────────────
  const tokens = new Map();     // sha256(token) → { userId, bind, exp, purpose, used }
  const challenges = new Map(); // nonce → { userId, deviceId, exp }
  const buckets = new Map();    // rate limits
  function limited(key, max, windowMs) {
    const t = now();
    const b = (buckets.get(key) || []).filter(x => t - x < windowMs);
    if (b.length >= max) { buckets.set(key, b); return true; }
    b.push(t);
    buckets.set(key, b);
    return false;
  }
  const failed = (key, max, windowMs) => (buckets.get(`f:${key}`) || []).filter(x => now() - x < windowMs).length >= max;
  const noteFail = key => buckets.set(`f:${key}`, [...(buckets.get(`f:${key}`) || []).filter(x => now() - x < 10 * 60_000), now()]);
  setInterval(() => { const t = now(); for (const [k, v] of tokens) if (v.exp < t) tokens.delete(k); for (const [k, v] of challenges) if (v.exp < t) challenges.delete(k); }, 60_000).unref?.();

  const bindOf = req => (req.device ? `d:${req.device.id}` : req.session ? `s:${req.session.id}` : null);

  function issueToken(req, purpose = 'open') {
    const raw = crypto.randomBytes(32).toString('base64url');
    const ttl = purpose === 'export' ? EXPORT_MS : UNLOCK_MS;
    tokens.set(sha(raw), { userId: req.user.id, bind: bindOf(req), exp: now() + ttl, purpose, used: false });
    return { token: raw, expiresAt: new Date(now() + ttl).toISOString(), purpose };
  }
  function tokenFor(req, header, purpose) {
    const raw = req.get(header);
    if (!raw) return null;
    const t = tokens.get(sha(raw));
    if (!t || t.exp < now() || t.userId !== req.user.id || t.bind !== bindOf(req) || t.purpose !== purpose) return null;
    return t;
  }

  // ── Middleware ───────────────────────────────────────────────────────────
  function available(req, res, next) {
    if (state.blocked || !state.master) return res.status(503).json({ error: 'The vault is unavailable on the server right now', vaultKeyMissing: true });
    // A capture-only token (app locked), and any request without a real identity, never reach the vault
    if (req.device?.scope === 'capture') return res.status(403).json({ error: 'Not available while the app is locked', locked: true });
    if (!req.user || !bindOf(req)) return res.status(401).json({ error: 'Unauthorized' });
    next();
  }
  function unlocked(req, res, next) {
    if (limited(`d:${req.user.id}`, 600, 60_000)) return res.status(429).json({ error: 'Too many requests' });
    const t = tokenFor(req, 'x-vault-token', 'open');
    if (!t) return res.status(423).json({ error: 'The vault is locked', vaultLocked: true });
    req.vaultToken = t;
    res.set('Cache-Control', 'no-store');
    next();
  }

  // ── Document shape ───────────────────────────────────────────────────────
  function cleanDoc(input, previous) {
    const d = {
      id: previous?.id || newId('d'),
      personId: cap(input.personId ?? previous?.personId, 40),
      type: TYPES.includes(input.type) ? input.type : (previous?.type || 'other'),
      title: cap(input.title ?? previous?.title, 120),
      holder: cap(input.holder ?? previous?.holder, 120),
      number: cap(input.number ?? previous?.number, 60),
      issuer: cap(input.issuer ?? previous?.issuer, 120),
      issuedOn: input.issuedOn !== undefined ? isoDate(input.issuedOn) : (previous?.issuedOn || null),
      expiresOn: input.expiresOn !== undefined ? isoDate(input.expiresOn) : (previous?.expiresOn || null),
      notes: cap(input.notes ?? previous?.notes, 2000),
      subtype: cap(input.subtype ?? previous?.subtype, 40), // insurance: health / dental / vision / auto
      files: previous?.files || [],
      reminders: previous?.reminders || { enabled: true, days: null },
      shares: previous?.shares || [],
      createdAt: previous?.createdAt || new Date(now()).toISOString(),
      updatedAt: new Date(now()).toISOString(),
    };
    if (input.reminders && typeof input.reminders === 'object') {
      const days = Array.isArray(input.reminders.days) ? input.reminders.days.map(Number).filter(n => Number.isFinite(n) && n >= 1 && n <= 1100).slice(0, 5) : null;
      d.reminders = { enabled: input.reminders.enabled !== false, days: days?.length ? days : null };
    }
    return d;
  }
  const publicDoc = d => ({ ...d, shares: undefined, sharedWith: (d.shares || []).map(s => ({ userId: s.userId, mode: s.mode, at: s.at })) });
  const nameOf = id => { const u = users.getUser(id); return u ? (u.displayName || u.username) : 'Someone'; };

  // ── Routes ───────────────────────────────────────────────────────────────
  function register(app, { express }) {
    const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE, files: 1 } });
    const json = express.json({ limit: '64kb' });
    const base = [available];
    const guard = [available, unlocked];

    // Where things stand (needs no unlock): can this account use the vault, is this phone enrolled
    app.get('/api/vault/status', base, (req, res) => {
      const enrolled = !!(req.device && readDevices()[req.device.id]?.userId === req.user.id);
      const t = tokenFor(req, 'x-vault-token', 'open');
      res.json({ available: true, native: !!req.device, enrolled, passkey: !!(passkeys && !req.device && passkeys.hasPasskey(req.user.id)), unlockedUntil: t ? new Date(t.exp).toISOString() : null, types: TYPES, twoFactor: !!req.user.totpSecret });
    });

    // Web: password (+ 2FA code) again. The installed app unlocks with its biometric key instead.
    app.post('/api/vault/unlock/password', base, json, async (req, res) => {
      if (req.device) return res.status(403).json({ error: 'On the phone the vault opens with your fingerprint' });
      const key = `pw:${req.user.id}`;
      if (failed(key, 5, 10 * 60_000) || limited(`ip:${req.ip}`, 30, 10 * 60_000)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
      const { password, code, purpose } = req.body || {};
      const user = users.getUser(req.user.id);
      const ok = user?.passwordHash && await bcrypt.compare(String(password || ''), user.passwordHash);
      if (!ok) { noteFail(key); audit(req.user.id, 'unlock_failed', req); return res.status(401).json({ error: 'That password didn’t work' }); }
      if (user.totpSecret) {
        if (!code) return res.json({ twoFactorRequired: true });
        if (!users.checkSecondFactor(user, code)) { noteFail(key); audit(req.user.id, 'unlock_failed', req); return res.status(401).json({ error: 'That code didn’t work', twoFactorRequired: true }); }
      }
      audit(req.user.id, purpose === 'export' ? 'reauth_export' : 'opened', req);
      res.json(issueToken(req, purpose === 'export' ? 'export' : 'open'));
    });

    // Web: Face ID / Touch ID / Windows Hello (a passkey with user verification REQUIRED) -> the same unlock token.
    // The password (+ 2FA) route above stays as the fallback.
    app.post('/api/vault/unlock/webauthn/options', base, json, async (req, res) => {
      if (req.device || !passkeys) return res.status(403).json({ error: 'Passkeys are for the web app' });
      if (limited(`wa:${req.user.id}`, 20, 10 * 60_000)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
      try {
        const options = await passkeys.unlockOptions(req, req.user.id);
        if (!options) return res.status(409).json({ error: 'No passkey on this device yet — use your password', noPasskey: true });
        res.json(options);
      } catch (err) { res.status(err.status || 400).json({ error: err.status ? err.message : 'Face ID is not available here' }); }
    });
    app.post('/api/vault/unlock/webauthn', base, json, async (req, res) => {
      if (req.device || !passkeys) return res.status(403).json({ error: 'Passkeys are for the web app' });
      const key = `wa:${req.user.id}`;
      if (failed(key, 8, 10 * 60_000)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
      try {
        const ok = await passkeys.verifyUnlock(req, req.user.id, req.body?.response);
        if (!ok) throw new Error('not verified');
      } catch { noteFail(key); audit(req.user.id, 'unlock_failed', req); return res.status(401).json({ error: 'Face ID didn’t work — use your password' }); }
      const purpose = req.body?.purpose === 'export' ? 'export' : 'open';
      audit(req.user.id, purpose === 'export' ? 'reauth_export' : 'opened', req);
      res.json(issueToken(req, purpose));
    });

    // Phone: enrol the biometric-bound key (needs the account password once)
    app.post('/api/vault/enroll', base, json, async (req, res) => {
      if (!req.device) return res.status(403).json({ error: 'Only the installed app can enrol a fingerprint key' });
      const key = `enroll:${req.user.id}`;
      if (failed(key, 5, 10 * 60_000)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
      const { password, code, publicKey, label } = req.body || {};
      const user = users.getUser(req.user.id);
      const ok = user?.passwordHash && await bcrypt.compare(String(password || ''), user.passwordHash);
      if (!ok) { noteFail(key); return res.status(401).json({ error: 'That password didn’t work' }); }
      if (user.totpSecret) {
        if (!code) return res.json({ twoFactorRequired: true });
        if (!users.checkSecondFactor(user, code)) { noteFail(key); return res.status(401).json({ error: 'That code didn’t work', twoFactorRequired: true }); }
      }
      let der;
      try { der = Buffer.from(String(publicKey || ''), 'base64'); crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }); } catch { return res.status(400).json({ error: 'That is not a public key' }); }
      const all = readDevices();
      all[req.device.id] = { userId: req.user.id, publicKey: der.toString('base64'), label: cap(label, 60) || 'Phone', enrolledAt: new Date(now()).toISOString() };
      writeDevices(all);
      audit(req.user.id, 'enrolled', req);
      res.json({ success: true });
    });

    app.post('/api/vault/challenge', base, (req, res) => {
      const dev = req.device && readDevices()[req.device.id];
      if (!dev || dev.userId !== req.user.id) return res.status(409).json({ error: 'Set up the vault on this phone first', needsEnroll: true });
      if (limited(`ch:${req.user.id}`, 20, 60_000)) return res.status(429).json({ error: 'Too many requests' });
      const nonce = crypto.randomBytes(32).toString('base64');
      challenges.set(nonce, { userId: req.user.id, deviceId: req.device.id, exp: now() + CHALLENGE_MS });
      res.json({ nonce, expiresInSec: CHALLENGE_MS / 1000 });
    });

    // The phone signed the challenge with its biometric-bound key: the server verifies it, so a stolen device token alone is useless
    app.post('/api/vault/unlock/biometric', base, json, (req, res) => {
      const { nonce, signature, purpose } = req.body || {};
      const key = `bio:${req.user.id}`;
      if (failed(key, 8, 10 * 60_000)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
      const ch = challenges.get(String(nonce || ''));
      challenges.delete(String(nonce || '')); // one use
      const dev = req.device && readDevices()[req.device.id];
      let valid = false;
      if (ch && ch.exp > now() && ch.userId === req.user.id && ch.deviceId === req.device?.id && dev?.userId === req.user.id) {
        try {
          valid = crypto.verify('sha256', Buffer.from(nonce, 'base64'), { key: crypto.createPublicKey({ key: Buffer.from(dev.publicKey, 'base64'), format: 'der', type: 'spki' }), dsaEncoding: 'der' }, Buffer.from(String(signature || ''), 'base64'));
        } catch { valid = false; }
      }
      if (!valid) { noteFail(key); audit(req.user.id, 'unlock_failed', req); return res.status(401).json({ error: 'The fingerprint check failed' }); }
      audit(req.user.id, purpose === 'export' ? 'reauth_export' : 'opened', req);
      res.json(issueToken(req, purpose === 'export' ? 'export' : 'open'));
    });

    app.post('/api/vault/lock', base, (req, res) => {
      const raw = req.get('x-vault-token');
      if (raw) tokens.delete(sha(raw));
      res.json({ success: true });
    });

    // Everything below needs the unlock token
    app.get('/api/vault', guard, (req, res) => {
      const meta = readMeta(req.user.id);
      res.json({ people: meta.people, docs: meta.docs.map(publicDoc), types: TYPES });
    });

    app.put('/api/vault/people', guard, json, async (req, res) => {
      const list = (Array.isArray(req.body?.people) ? req.body.people : []).slice(0, 30)
        .map(p => ({ id: /^p_[a-z0-9]{2,24}$/.test(p?.id || '') ? p.id : newId('p'), name: cap(p?.name, 40) })).filter(p => p.name);
      if (!list.length) return res.status(400).json({ error: 'At least one person' });
      await mutate(req.user.id, meta => {
        const keep = new Set(list.map(p => p.id));
        const orphaned = meta.docs.filter(d => !keep.has(d.personId));
        if (orphaned.length) throw Object.assign(new Error('Move or delete that person’s documents first'), { status: 409 });
        meta.people = list;
      }).then(() => { publish([req.user.id], { type: 'vault' }); res.json({ people: list }); })
        .catch(err => res.status(err.status || 500).json({ error: err.message }));
    });

    // Files first (one per request), then the document that lists their ids
    app.post('/api/vault/files', guard, (req, res) => {
      upload.single('file')(req, res, err => {
        if (err) return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'That file is too large (15 MB max)' : 'Upload failed' });
        if (!req.file || !MIME_OK.test(req.file.mimetype)) return res.status(415).json({ error: 'Photos (JPEG, PNG, WebP) and PDFs only' });
        const id = putFile(req.user.id, req.file.buffer);
        res.json({ id, mime: req.file.mimetype, size: req.file.size });
      });
    });

    app.get('/api/vault/files/:id', guard, (req, res) => {
      try {
        const meta = readMeta(req.user.id);
        const entry = meta.docs.flatMap(d => d.files).find(f => f.id === req.params.id);
        if (!entry) return res.status(404).json({ error: 'Not found' });
        const buf = getFile(req.user.id, entry.id);
        audit(req.user.id, 'viewed', req, { doc: meta.docs.find(d => d.files.some(f => f.id === entry.id))?.id });
        res.set({ 'Content-Type': entry.mime, 'Content-Length': buf.length, 'X-Content-Type-Options': 'nosniff' }).send(buf);
      } catch { res.status(404).json({ error: 'Not found' }); }
    });

    app.post('/api/vault/docs', guard, json, async (req, res) => {
      const meta0 = readMeta(req.user.id);
      if (meta0.docs.length >= MAX_DOCS) return res.status(409).json({ error: 'The vault is full' });
      try {
        const doc = await mutate(req.user.id, meta => {
          const d = cleanDoc(req.body || {});
          if (!meta.people.some(p => p.id === d.personId)) d.personId = meta.people[0].id;
          d.files = attachFiles(req.user.id, d, req.body?.files, []);
          meta.docs.push(d);
          return d;
        });
        audit(req.user.id, 'added', req, { doc: doc.id });
        publish([req.user.id], { type: 'vault' });
        res.status(201).json(publicDoc(doc));
      } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
    });

    app.put('/api/vault/docs/:id', guard, json, async (req, res) => {
      try {
        const doc = await mutate(req.user.id, meta => {
          const prev = meta.docs.find(d => d.id === req.params.id);
          if (!prev) throw Object.assign(new Error('Not found'), { status: 404 });
          const d = cleanDoc(req.body || {}, prev);
          if (!meta.people.some(p => p.id === d.personId)) d.personId = prev.personId;
          const wanted = Array.isArray(req.body?.files) ? req.body.files : prev.files;
          d.files = attachFiles(req.user.id, d, wanted, prev.files);
          for (const f of prev.files) if (!d.files.some(x => x.id === f.id)) deleteFile(req.user.id, f.id);
          Object.assign(prev, d);
          return prev;
        });
        audit(req.user.id, 'edited', req, { doc: doc.id });
        publish([req.user.id], { type: 'vault' });
        res.json(publicDoc(doc));
      } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
    });

    app.delete('/api/vault/docs/:id', guard, async (req, res) => {
      try {
        await mutate(req.user.id, meta => {
          const i = meta.docs.findIndex(d => d.id === req.params.id);
          if (i < 0) throw Object.assign(new Error('Not found'), { status: 404 });
          const [gone] = meta.docs.splice(i, 1);
          gone.files.forEach(f => deleteFile(req.user.id, f.id));
        });
        dropShares(req.user.id, req.params.id);
        audit(req.user.id, 'deleted', req, { doc: req.params.id });
        publish([req.user.id], { type: 'vault' });
        res.json({ success: true });
      } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
    });

    function attachFiles(userId, doc, wanted, existing) {
      const list = (Array.isArray(wanted) ? wanted : []).slice(0, MAX_FILES_PER_DOC);
      const out = [];
      for (const f of list) {
        const id = String(f?.id || '');
        if (!/^[0-9a-f]{32}$/.test(id) || !fs.existsSync(fileOf(userId, id))) continue;
        const known = existing.find(x => x.id === id);
        const mime = known?.mime || (MIME_OK.test(f.mime) ? f.mime : 'image/jpeg');
        out.push({ id, side: ['front', 'back', 'page'].includes(f.side) ? f.side : 'page', mime, size: known?.size || Number(f.size) || 0 });
      }
      return out;
    }

    // ── Sharing (read-only) ──────────────────────────────────────────────
    app.post('/api/vault/docs/:id/share', guard, json, async (req, res) => {
      const target = users.getUser(String(req.body?.userId || ''));
      if (!target || target.disabled || target.id === req.user.id) return res.status(400).json({ error: 'Pick another person with an account' });
      try {
        await mutate(req.user.id, meta => {
          const d = meta.docs.find(x => x.id === req.params.id);
          if (!d) throw Object.assign(new Error('Not found'), { status: 404 });
          if (!d.shares.some(s => s.userId === target.id)) d.shares.push({ userId: target.id, mode: 'read', at: new Date(now()).toISOString() });
        });
        const s = readShares();
        const list = (s[target.id] || []).filter(e => !(e.ownerId === req.user.id && e.docId === req.params.id));
        list.push({ ownerId: req.user.id, docId: req.params.id, at: new Date(now()).toISOString() });
        s[target.id] = list;
        writeShares(s);
        audit(req.user.id, 'shared', req, { doc: req.params.id, with: target.id, withName: nameOf(target.id) });
        audit(target.id, 'shared_with_me', req, { doc: req.params.id, from: req.user.id, fromName: nameOf(req.user.id), device: 'Shared access' });
        publish([req.user.id, target.id], { type: 'vault' });
        res.json({ success: true });
      } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
    });

    app.delete('/api/vault/docs/:id/share/:userId', guard, async (req, res) => {
      try {
        await mutate(req.user.id, meta => {
          const d = meta.docs.find(x => x.id === req.params.id);
          if (!d) throw Object.assign(new Error('Not found'), { status: 404 });
          d.shares = d.shares.filter(s => s.userId !== req.params.userId);
        });
        dropShares(req.user.id, req.params.id, req.params.userId);
        audit(req.user.id, 'unshared', req, { doc: req.params.id, with: req.params.userId, withName: nameOf(req.params.userId) });
        publish([req.user.id, req.params.userId], { type: 'vault' });
        res.json({ success: true });
      } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
    });

    function dropShares(ownerId, docId, onlyFor = null) {
      const s = readShares();
      let changed = false;
      for (const uid of Object.keys(s)) {
        if (onlyFor && uid !== onlyFor) continue;
        const keep = s[uid].filter(e => !(e.ownerId === ownerId && e.docId === docId));
        if (keep.length !== s[uid].length) { s[uid] = keep; changed = true; }
      }
      if (changed) writeShares(s);
    }

    // Documents others shared with me (read-only; the files stream through the same unlock)
    app.get('/api/vault/shared', guard, (req, res) => {
      const out = [];
      for (const e of sharedWith(req.user.id)) {
        try {
          const owner = readMeta(e.ownerId);
          const d = owner.docs.find(x => x.id === e.docId && x.shares.some(s => s.userId === req.user.id));
          if (!d) continue;
          const person = owner.people.find(p => p.id === d.personId);
          out.push({ ...publicDoc(d), sharedWithMe: true, ownerId: e.ownerId, ownerName: nameOf(e.ownerId), personName: person?.name || '', sharedWith: undefined });
        } catch { /* an owner's vault we can't read is skipped */ }
      }
      audit(req.user.id, 'opened_shared', req);
      res.json({ docs: out });
    });

    app.get('/api/vault/shared/:ownerId/files/:id', guard, (req, res) => {
      try {
        const link = sharedWith(req.user.id).filter(e => e.ownerId === req.params.ownerId);
        const owner = readMeta(req.params.ownerId);
        const doc = owner.docs.find(d => link.some(e => e.docId === d.id) && d.shares.some(s => s.userId === req.user.id) && d.files.some(f => f.id === req.params.id));
        if (!doc) return res.status(404).json({ error: 'Not found' });
        const entry = doc.files.find(f => f.id === req.params.id);
        const buf = getFile(req.params.ownerId, entry.id);
        audit(req.user.id, 'viewed_shared', req, { doc: doc.id });
        audit(req.params.ownerId, 'viewed_by_other', req, { doc: doc.id, by: req.user.id, byName: nameOf(req.user.id), device: 'Shared access' });
        res.set({ 'Content-Type': entry.mime, 'Content-Length': buf.length, 'X-Content-Type-Options': 'nosniff' }).send(buf);
      } catch { res.status(404).json({ error: 'Not found' }); }
    });

    // ── Export one document as a PDF (owner only, fresh single-use proof, unencrypted file) ──
    app.get('/api/vault/docs/:id/export.pdf', guard, async (req, res) => {
      const t = tokenFor(req, 'x-vault-export', 'export');
      if (!t || t.used) return res.status(401).json({ error: 'Confirm with your fingerprint (or password) again to export', needsFresh: true });
      t.used = true;
      try {
        const { PDFDocument, StandardFonts } = require('pdf-lib');
        const meta = readMeta(req.user.id);
        const doc = meta.docs.find(d => d.id === req.params.id);
        if (!doc) return res.status(404).json({ error: 'Not found' });
        const pdf = await PDFDocument.create();
        const font = await pdf.embedFont(StandardFonts.Helvetica);
        for (const f of doc.files) {
          const buf = getFile(req.user.id, f.id);
          if (f.mime === 'application/pdf') {
            const src = await PDFDocument.load(buf);
            (await pdf.copyPages(src, src.getPageIndices())).forEach(p => pdf.addPage(p));
            continue;
          }
          const img = f.mime === 'image/png' ? await pdf.embedPng(buf) : f.mime === 'image/webp' ? null : await pdf.embedJpg(buf);
          if (!img) continue; // WebP can't be embedded: re-save the photo as JPEG
          const page = pdf.addPage([595, 842]);
          const s = Math.min(515 / img.width, 740 / img.height);
          page.drawText(String(doc.title || 'Document').slice(0, 80), { x: 40, y: 810, size: 12, font });
          page.drawImage(img, { x: (595 - img.width * s) / 2, y: 780 - img.height * s, width: img.width * s, height: img.height * s });
        }
        if (!pdf.getPageCount()) return res.status(422).json({ error: 'Nothing to export (WebP photos need to be re-saved as JPEG)' });
        const bytes = Buffer.from(await pdf.save());
        audit(req.user.id, 'exported', req, { doc: doc.id });
        res.set({ 'Content-Type': 'application/pdf', 'Content-Length': bytes.length, 'Content-Disposition': 'attachment; filename="document.pdf"' }).send(bytes);
      } catch (err) { res.status(500).json({ error: 'Export failed' }); }
    });

    app.get('/api/vault/activity', guard, (req, res) => res.json({ entries: readAudit(req.user.id) }));

    // Admin: is the key missing while vault data exists? (shown as an alert in Settings → Admin)
    app.get('/api/admin/vault-status', (req, res) => {
      if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Not available for this account' });
      res.json({ keyPresent: !!state.master, blocked: state.blocked, reason: state.blockedReason, dataExists: anyVaultData() });
    });
  }

  /** Copy the encrypted vault blobs as they are (never decrypted) into ARCHIVE/_backups/vault-<date>/, keep the last 7 */
  function backup() {
    if (!anyVaultData()) return null;
    const root = path.join(archivePath, '_backups');
    const dest = path.join(root, `vault-${new Date(now()).toISOString().slice(0, 10)}`);
    fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
    for (const id of fs.readdirSync(usersDir)) {
      const src = vaultDir(id);
      if (fs.existsSync(src)) fs.cpSync(src, path.join(dest, id), { recursive: true, force: true });
    }
    const old = fs.readdirSync(root).filter(n => /^vault-\d{4}-\d{2}-\d{2}$/.test(n)).sort().slice(0, -7);
    for (const n of old) fs.rmSync(path.join(root, n), { recursive: true, force: true });
    return dest;
  }

  return { register, backup, state, _test: { readMeta, writeMeta, getFile, putFile, tokens, readAudit, init, vaultDir, keyOf, mutate } };
}

module.exports = { createVault, TYPES };
