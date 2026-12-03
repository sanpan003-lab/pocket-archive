'use strict';
// Vault tests (2.14.0). Run from a folder with node_modules (the backend copy):  node --test vault.test.js
// Crypto + AI guard + structural exclusions run in-process; the API tests start the REAL server (fake archive, fake accounts).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const { spawn } = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-vault-test-'));
const ARCHIVE = path.join(TMP, 'archive');
const CONFIG_DIR = path.join(TMP, 'config');
fs.mkdirSync(ARCHIVE, { recursive: true });
fs.mkdirSync(CONFIG_DIR, { recursive: true });
fs.writeFileSync(path.join(CONFIG_DIR, 'config.json'), '{}');
process.env.ARCHIVE_PATH = ARCHIVE;
process.env.CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-1234';

const vc = require('./vaultCrypto');
const aiGate = require('./aiGate');
const users = require('./users');

const SENTINEL_TITLE = 'ZQX-Passport-Sentinel';
const SENTINEL_NUMBER = 'P87654321XQ';
// A fake "scan": JPEG header + recognisable bytes (never a real document)
// A valid 1×1 PNG, built here (for the export test: pdf-lib must be able to embed it)
const zlib = require('zlib');
const crc32 = buf => { let c, crc = ~0; for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; };
const chunk = (type, data) => { const t = Buffer.concat([Buffer.from(type), data]); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(t)); return Buffer.concat([len, t, crc]); };
const FAKE_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 200, 30, 30]))), chunk('IEND', Buffer.alloc(0))]);
const FAKE_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF'), Buffer.from('FAKE-TEST-IMAGE-NOT-A-REAL-DOCUMENT-'.repeat(40)), Buffer.from([0xff, 0xd9])]);

// ── crypto ────────────────────────────────────────────────────────────────
test('encrypt/decrypt round trip', () => {
  const key = vc.deriveUserKey(crypto.randomBytes(32), 'u_a');
  const blob = vc.seal(key, Buffer.from('hello vault'), vc.aad.meta('u_a'));
  assert.equal(vc.open(key, blob, vc.aad.meta('u_a')).toString(), 'hello vault');
  assert.equal(blob[0], 1);
  assert.equal(blob.length, 1 + 12 + 16 + 'hello vault'.length);
});

test('a unique random IV per blob (same plaintext → different blobs)', () => {
  const key = vc.deriveUserKey(crypto.randomBytes(32), 'u_a');
  const ivs = new Set();
  for (let i = 0; i < 50; i++) ivs.add(vc.seal(key, Buffer.from('same'), 'x').subarray(1, 13).toString('hex'));
  assert.equal(ivs.size, 50);
});

test('tamper detection: any modified byte fails (iv, tag, ciphertext, version, truncation)', () => {
  const key = vc.deriveUserKey(crypto.randomBytes(32), 'u_a');
  const blob = vc.seal(key, Buffer.from('a longer secret document body'), 'aad');
  for (const i of [0, 1, 12, 13, 28, 29, blob.length - 1]) {
    const bad = Buffer.from(blob);
    bad[i] ^= 0x01;
    assert.throws(() => vc.open(key, bad, 'aad'), undefined, `byte ${i}`);
  }
  assert.throws(() => vc.open(key, blob.subarray(0, blob.length - 1), 'aad'));
  assert.throws(() => vc.open(key, Buffer.alloc(5), 'aad'));
});

test('wrong user key fails; a blob is bound to its owner and name (AAD)', () => {
  const master = crypto.randomBytes(32);
  const a = vc.deriveUserKey(master, 'u_a');
  const b = vc.deriveUserKey(master, 'u_b');
  assert.notDeepEqual(a, b);
  const blob = vc.seal(a, Buffer.from('mine'), vc.aad.file('u_a', 'f1'));
  assert.throws(() => vc.open(b, blob, vc.aad.file('u_a', 'f1')), undefined, 'other user key');
  assert.throws(() => vc.open(a, blob, vc.aad.file('u_b', 'f1')), undefined, 'swapped owner');
  assert.throws(() => vc.open(a, blob, vc.aad.file('u_a', 'f2')), undefined, 'swapped file name');
  assert.throws(() => vc.open(vc.deriveUserKey(crypto.randomBytes(32), 'u_a'), blob, vc.aad.file('u_a', 'f1')), undefined, 'other master key');
});

test('master key: created once (0600), never overwritten, and a missing key with data present refuses to make a new one', () => {
  const dir = path.join(TMP, 'keytest');
  const k1 = vc.loadMasterKey(dir);
  assert.equal(k1.length, 32);
  if (process.platform !== 'win32') assert.equal(fs.statSync(vc.keyFile(dir)).mode & 0o777, 0o600);
  assert.deepEqual(vc.loadMasterKey(dir), k1, 'second start reads the same key');
  fs.unlinkSync(vc.keyFile(dir));
  assert.throws(() => vc.loadMasterKey(dir, { dataExists: true }), e => e.code === 'VAULT_KEY_MISSING');
  assert.equal(fs.existsSync(vc.keyFile(dir)), false, 'no new key was written');
  fs.writeFileSync(vc.keyFile(dir), 'not-a-key');
  assert.throws(() => vc.loadMasterKey(dir), /256-bit/);
});

test('startup check: key missing + vault data present → vault OFF with an admin alert, existing data untouched', () => {
  const arch = path.join(TMP, 'arch-missing-key');
  const cfg = path.join(TMP, 'cfg-missing-key');
  fs.mkdirSync(path.join(arch, 'users', 'u_x', '_vault'), { recursive: true });
  fs.writeFileSync(path.join(arch, 'users', 'u_x', '_vault', 'vault.json.enc'), 'blob');
  const errors = [];
  const { createVault } = require('./vault');
  const v = createVault({ archivePath: arch, configDir: cfg, users, logger: { error: m => errors.push(m), warn() {} } });
  assert.equal(v.state.blocked, true);
  assert.equal(fs.existsSync(path.join(cfg, 'vault.key')), false, 'must not create a key');
  assert.equal(fs.readFileSync(path.join(arch, 'users', 'u_x', '_vault', 'vault.json.enc'), 'utf8'), 'blob');
  assert.ok(errors.some(e => /Vault is OFF/.test(e)));
});

// ── the AI layer ──────────────────────────────────────────────────────────
test('AI layer: vault items are blocked by their SOURCE, by path and by bytes', () => {
  assert.throws(() => aiGate.assertNotVault({ source: 'vault', title: 'Passport' }), aiGate.VaultBlockedError);
  assert.throws(() => aiGate.assertNotVault([{ ok: 1 }, { nested: { vault: true } }]), aiGate.VaultBlockedError);
  assert.throws(() => aiGate.assertNotVault({ kind: 'vault' }), aiGate.VaultBlockedError);
  assert.throws(() => aiGate.assertNotVault('/data/archive/users/u_a/_vault/abc123.bin'), aiGate.VaultBlockedError);
  assert.throws(() => aiGate.assertNotVault('C:\\archive\\users\\u_a\\_vault\\x.bin'), aiGate.VaultBlockedError);
  assert.throws(() => aiGate.assertNotVault(aiGate.markVault(Buffer.from('bytes'))), aiGate.VaultBlockedError);
  aiGate.assertNotVault('/data/archive/users/u_a/07_Quick_Notes/qn_1.json', { source: 'voice' }, 'hello');
});

test('AI layer: the real AI functions refuse vault input before any network call', async () => {
  const qc = require('./quickCapture');
  await assert.rejects(qc.transcribe('/x/users/u_a/_vault/abc.bin', '.bin'), aiGate.VaultBlockedError);
});

test('AI layer: every AI call site is behind the guard, and no AI module imports the vault', () => {
  const files = ['quickCapture.js', 'documents.js', 'projects.js', 'server.js'];
  for (const f of files) {
    const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
    const calls = (src.match(/\.messages\.create\(|\.interactions\.create\(|\.generateContent\(/g) || []).length;
    const guards = (src.match(/assertNotVault\(/g) || []).length;
    assert.ok(calls > 0 && guards >= 1, `${f} has AI calls and guards`);
    assert.ok(!/require\(['"]\.\/vault(Crypto)?['"]\)/.test(src.replace(/require\('\.\/vault'\)\.createVault/, '')), `${f} must not import the vault`);
  }
  // each function that creates a client has the guard within its first lines
  const qc = fs.readFileSync(path.join(__dirname, 'quickCapture.js'), 'utf8');
  for (const fn of ['transcribe', 'readImage', 'classify', 'summarize', 'suggestTitle']) {
    const m = qc.match(new RegExp(`async function ${fn}\\([^)]*\\) \\{\\r?\\n\\s*aiGate\\.assertNotVault`));
    assert.ok(m, `${fn} starts with the guard`);
  }
});

// ── nothing else reads the vault ──────────────────────────────────────────
test('exclusions: search, offline, widget feeds, sharing/SSE, Quick Capture, calendar and pocket_sync never touch the vault', () => {
  const plain = ['search.js', 'search-core.mjs', 'offline.js', 'quickCapture.js', 'quickAppend.js', 'googleCalendar.js', 'phoneActions.js', 'projects.js', 'documents.js', 'attachments.js', 'places.js', 'userContext.js', path.join('sync', 'pocket_sync.py')];
  for (const f of plain) {
    const p = path.join(__dirname, f);
    if (!fs.existsSync(p)) continue;
    const src = fs.readFileSync(p, 'utf8');
    assert.ok(!/_vault|vault\.json|vaultCrypto|require\(['"]\.\/vault['"]\)/.test(src.replace(/aiGate\.assertNotVault|assertNotVault/g, '')), `${f} must not reference the vault`);
  }
  // the live stream carries only { type: 'vault' }
  const v = fs.readFileSync(path.join(__dirname, 'vault.js'), 'utf8');
  const publishes = v.match(/publish\([^;]*\);/g) || [];
  assert.ok(publishes.length >= 5);
  for (const p of publishes) assert.match(p, /\{ type: 'vault' \}/, p);
  // the Android side: widget / watch / offline sync / Quick Capture code has no vault reference
  const android = path.join(__dirname, 'frontend', 'android');
  if (fs.existsSync(android)) {
    const bad = [];
    const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!['build', 'node_modules', '.gradle'].includes(e.name)) walk(p); } else if (/\.kt$/.test(e.name) && /[\\/](widget|wear)[\\/]|WidgetData|WidgetSource|WearBridge|SyncEngine|QuickCaptureTile|UploadWorker|Uploader/.test(p) && /vault/i.test(fs.readFileSync(p, 'utf8'))) bad.push(p); } };
    walk(android);
    assert.deepEqual(bad, [], 'widget/watch/sync code must not mention the vault');
  }
});

// ── the real server ───────────────────────────────────────────────────────
let server; let port; let admin; let member;
const freePort = () => new Promise(res => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });

async function http(method, url, { cookie, bearer, vault, exportToken, body, form } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (vault) headers['x-vault-token'] = vault;
  if (exportToken) headers['x-vault-export'] = exportToken;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers, body: payload });
  const type = res.headers.get('content-type') || '';
  const data = /json/.test(type) ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, headers: res.headers };
}
async function login(username, password) {
  const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  assert.equal(res.status, 200, 'login');
  return res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
}
async function unlockWeb(cookie, password, purpose) {
  const r = await http('POST', '/api/vault/unlock/password', { cookie, body: { password, purpose } });
  assert.equal(r.status, 200, `unlock ${JSON.stringify(r.data)}`);
  return r.data.token;
}
const upload = async (cookie, vault, buf = FAKE_JPEG, mime = 'image/jpeg') => {
  const form = new FormData();
  form.append('file', new Blob([buf], { type: mime }), 'x.jpg');
  return http('POST', '/api/vault/files', { cookie, vault, form });
};

test.before(async () => {
  const a = users.createUser({ username: 'admin1', displayName: 'Admin One', role: 'admin', password: 'correct-horse-1', mustChangePassword: false });
  const m = users.createUser({ username: 'minal1', displayName: 'Minal', role: 'member', plan: 'lite', password: 'battery-staple-2', mustChangePassword: false });
  users.updateUsers?.call; // (kept simple)
  const file = users.readUsersFile();
  file.migratedAt = new Date().toISOString();
  users.writeUsersFile(file);
  admin = { id: a.id, password: 'correct-horse-1' };
  member = { id: m.id, password: 'battery-staple-2' };
  port = await freePort();
  server = spawn(process.execPath, ['server.js'], { cwd: __dirname, env: { ...process.env, PORT: String(port), NODE_ENV: 'test' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  server.stdout.on('data', d => { out += d; });
  server.stderr.on('data', d => { out += d; });
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return; } catch { /* starting */ }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(`server did not start:\n${out.slice(-1500)}`);
});
test.after(() => { server?.kill(); });

test('API: locked until unlocked; capture-only and plain device tokens never open it', async () => {
  const cookie = await login('admin1', admin.password);
  assert.equal((await http('GET', '/api/vault', { cookie })).status, 423, 'logged in but locked');
  assert.equal((await http('GET', '/api/vault')).status, 401, 'no login');
  const dev = users.createDeviceToken(admin.id, 'Test phone');
  assert.equal((await http('GET', '/api/vault', { bearer: dev.token })).status, 423, 'device token alone: locked');
  const cap = users.createCaptureToken(dev.device);
  const r = await http('GET', '/api/vault', { bearer: cap.token });
  assert.ok([401, 403].includes(r.status), `capture token refused (${r.status})`);
  assert.equal((await http('POST', '/api/vault/unlock/password', { bearer: dev.token, body: { password: admin.password } })).status, 403, 'password unlock is web only');
  const forged = (await http('GET', '/api/vault', { cookie, vault: 'x'.repeat(43) })).status;
  assert.equal(forged, 423, 'forged unlock token');
});

test('API: wrong password is refused and rate limited', async () => {
  const cookie = await login('minal1', member.password);
  for (let i = 0; i < 5; i++) assert.equal((await http('POST', '/api/vault/unlock/password', { cookie, body: { password: 'wrong-wrong' } })).status, 401);
  assert.equal((await http('POST', '/api/vault/unlock/password', { cookie, body: { password: member.password } })).status, 429, 'locked out after 5 failures');
});

let docId; let fileId; let cookieA;
test('API: add a fake document; metadata and file are encrypted on disk', async () => {
  cookieA = await login('admin1', admin.password);
  const token = await unlockWeb(cookieA, admin.password);
  const state = (await http('GET', '/api/vault', { cookie: cookieA, vault: token })).data;
  assert.deepEqual(state.people.map(p => p.name), ['Me', 'Minal', 'Riyaan', 'Mom', 'Dad']);
  const up = await upload(cookieA, token);
  assert.equal(up.status, 200);
  fileId = up.data.id;
  const created = await http('POST', '/api/vault/docs', { cookie: cookieA, vault: token, body: { personId: state.people[1].id, type: 'passport', title: SENTINEL_TITLE, holder: 'Test Person', number: SENTINEL_NUMBER, expiresOn: '2031-05-04', files: [{ id: fileId, side: 'front', mime: 'image/jpeg', size: FAKE_JPEG.length }] } });
  assert.equal(created.status, 201);
  docId = created.data.id;
  const back = await http('GET', `/api/vault/files/${fileId}`, { cookie: cookieA, vault: token });
  assert.equal(back.status, 200);
  assert.deepEqual(back.data, FAKE_JPEG, 'decrypts to the original bytes');

  const dir = path.join(ARCHIVE, 'users', admin.id, '_vault');
  const names = fs.readdirSync(dir).sort();
  assert.ok(names.includes('vault.json.enc') && names.includes('audit.enc'));
  for (const n of names) assert.match(n, /^(vault\.json\.enc|audit\.enc|[0-9a-f]{32}\.bin)$/, `file name ${n} reveals nothing`);
  for (const n of names) {
    const bytes = fs.readFileSync(path.join(dir, n));
    assert.notEqual(bytes.subarray(0, 3).toString('hex'), 'ffd8ff', `${n} has no JPEG header`);
    assert.ok(!bytes.includes('JFIF') && !bytes.includes('FAKE-TEST-IMAGE'), `${n} holds no plaintext image bytes`);
    for (const s of [SENTINEL_TITLE, SENTINEL_NUMBER, 'passport', 'Test Person', 'Minal']) assert.ok(!bytes.toString('latin1').includes(s) && !bytes.toString('base64').includes(Buffer.from(s).toString('base64').slice(0, 10)), `${n} does not contain "${s}"`);
  }
  assert.ok(!JSON.stringify(names).toLowerCase().includes('passport'));
});

test('API: tampering with a stored blob makes it unreadable (never garbage)', async () => {
  const token = await unlockWeb(cookieA, admin.password);
  const file = path.join(ARCHIVE, 'users', admin.id, '_vault', `${fileId}.bin`);
  const good = fs.readFileSync(file);
  const bad = Buffer.from(good); bad[bad.length - 5] ^= 0x40;
  fs.writeFileSync(file, bad);
  assert.equal((await http('GET', `/api/vault/files/${fileId}`, { cookie: cookieA, vault: token })).status, 404);
  fs.writeFileSync(file, good);
  assert.equal((await http('GET', `/api/vault/files/${fileId}`, { cookie: cookieA, vault: token })).status, 200);
});

test('API: another user cannot read it; an unlock token is bound to its session', async () => {
  const cookieM = await login('minal1', member.password);
  // (the earlier test used up Minal's password attempts: use the device path with a real biometric key below)
  assert.equal((await http('GET', '/api/vault', { cookie: cookieM })).status, 423);
  const token = await unlockWeb(cookieA, admin.password);
  const cookieA2 = await login('admin1', admin.password); // a second session of the same user
  assert.equal((await http('GET', '/api/vault', { cookie: cookieA2, vault: token })).status, 423, 'token from another session');
  assert.equal((await http('GET', `/api/vault/files/${fileId}`, { cookie: cookieM, vault: token })).status, 423);
});

test('API: biometric unlock — enrol with the password, signed challenge, replay and bad signature fail', async () => {
  const dev = users.createDeviceToken(admin.id, 'Test phone');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  assert.equal((await http('POST', '/api/vault/challenge', { bearer: dev.token })).status, 409, 'not enrolled yet');
  assert.equal((await http('POST', '/api/vault/enroll', { bearer: dev.token, body: { password: 'nope-nope-nope', publicKey: spki } })).status, 401);
  assert.equal((await http('POST', '/api/vault/enroll', { bearer: dev.token, body: { password: admin.password, publicKey: spki, label: 'Test phone' } })).status, 200);
  const sign = nonce => crypto.sign('sha256', Buffer.from(nonce, 'base64'), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
  const ch = (await http('POST', '/api/vault/challenge', { bearer: dev.token })).data;
  const sig = sign(ch.nonce);
  const ok = await http('POST', '/api/vault/unlock/biometric', { bearer: dev.token, body: { nonce: ch.nonce, signature: sig } });
  assert.equal(ok.status, 200);
  assert.equal((await http('GET', '/api/vault', { bearer: dev.token, vault: ok.data.token })).status, 200, 'the phone reads the vault with the proved token');
  assert.equal((await http('POST', '/api/vault/unlock/biometric', { bearer: dev.token, body: { nonce: ch.nonce, signature: sig } })).status, 401, 'replay');
  const ch2 = (await http('POST', '/api/vault/challenge', { bearer: dev.token })).data;
  const other = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
  const forged = crypto.sign('sha256', Buffer.from(ch2.nonce, 'base64'), { key: other, dsaEncoding: 'der' }).toString('base64');
  assert.equal((await http('POST', '/api/vault/unlock/biometric', { bearer: dev.token, body: { nonce: ch2.nonce, signature: forged } })).status, 401, 'key not enrolled');
  // another phone of the same user can't borrow this phone's key
  const dev2 = users.createDeviceToken(admin.id, 'Other phone');
  assert.equal((await http('POST', '/api/vault/challenge', { bearer: dev2.token })).status, 409);
  // an unlock token from the phone doesn't work on the web session
  assert.equal((await http('GET', '/api/vault', { cookie: cookieA, vault: ok.data.token })).status, 423);
});

test('live stream: only "vault changed" — no content, no ids of documents', async () => {
  const token = await unlockWeb(cookieA, admin.password);
  const res = await fetch(`http://127.0.0.1:${port}/api/events`, { headers: { cookie: cookieA } });
  const reader = res.body.getReader();
  let seen = '';
  const pump = (async () => { const dec = new TextDecoder(); for (;;) { const { value, done } = await reader.read(); if (done) return; seen += dec.decode(value); if (/event: vault/.test(seen)) return; } })();
  await new Promise(r => setTimeout(r, 300));
  await http('PUT', `/api/vault/docs/${docId}`, { cookie: cookieA, vault: token, body: { notes: 'a note that must never travel over SSE' } });
  await Promise.race([pump, new Promise(r => setTimeout(r, 4000))]);
  reader.cancel().catch(() => {});
  const events = seen.split('\n\n').filter(b => /event: vault/.test(b));
  assert.ok(events.length >= 1, 'a vault event arrived');
  for (const e of events) assert.equal(e.replace(/\r?\n/g, ' ').trim(), 'event: vault data: {"type":"vault"}');
  for (const s of [SENTINEL_TITLE, SENTINEL_NUMBER, docId, fileId, 'never travel']) assert.ok(!seen.includes(s), `the stream does not carry "${s}"`);
});

test('search and the other feeds never see vault documents', async () => {
  for (const url of [`/api/find?q=${SENTINEL_TITLE}`, `/api/find?q=${SENTINEL_NUMBER}`, '/api/quick', '/api/quick/recent?limit=50&full=1', '/api/shared', '/api/errands/active', '/api/errands/open', '/api/changes', '/api/projects', '/api/actions', '/api/offline/ids', '/api/offline/manifest']) {
    const r = await http('GET', url, { cookie: cookieA });
    const text = Buffer.isBuffer(r.data) ? r.data.toString() : JSON.stringify(r.data);
    // (a search answer may echo the query itself; anything beyond that echo would be a leak)
    for (const s of [SENTINEL_TITLE, SENTINEL_NUMBER, fileId, docId]) assert.ok(text.split(s).length - 1 <= (url.includes(s) ? 1 : 0), `${url} leaked "${s}"`);
  }
});

test('sharing: read-only, only after the recipient unlocks, revocable, both sides audited', async () => {
  const tokenA = await unlockWeb(cookieA, admin.password);
  assert.equal((await http('POST', `/api/vault/docs/${docId}/share`, { cookie: cookieA, vault: tokenA, body: { userId: admin.id } })).status, 400, 'not with yourself');
  assert.equal((await http('POST', `/api/vault/docs/${docId}/share`, { cookie: cookieA, vault: tokenA, body: { userId: member.id } })).status, 200);
  // Minal's phone (biometric-enrolled test key)
  const dev = users.createDeviceToken(member.id, 'Minal phone');
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  // Minal's password attempts are used up in this run; enrol through the user's own store instead of the API
  const devices = path.join(CONFIG_DIR, 'vault-devices.json');
  const all = fs.existsSync(devices) ? JSON.parse(fs.readFileSync(devices, 'utf8')) : {};
  all[dev.device.id] = { userId: member.id, publicKey: kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), label: 'Minal phone', enrolledAt: new Date().toISOString() };
  fs.writeFileSync(devices, JSON.stringify(all));
  const ch = (await http('POST', '/api/vault/challenge', { bearer: dev.token })).data;
  const sig = crypto.sign('sha256', Buffer.from(ch.nonce, 'base64'), { key: kp.privateKey, dsaEncoding: 'der' }).toString('base64');
  const tokenM = (await http('POST', '/api/vault/unlock/biometric', { bearer: dev.token, body: { nonce: ch.nonce, signature: sig } })).data.token;
  assert.equal((await http('GET', '/api/vault/shared', { bearer: dev.token })).status, 423, 'locked until unlocked');
  const shared = await http('GET', '/api/vault/shared', { bearer: dev.token, vault: tokenM });
  assert.equal(shared.data.docs.length, 1);
  assert.equal(shared.data.docs[0].title, SENTINEL_TITLE);
  assert.equal(shared.data.docs[0].ownerName, 'Admin One');
  const f = await http('GET', `/api/vault/shared/${admin.id}/files/${fileId}`, { bearer: dev.token, vault: tokenM });
  assert.equal(f.status, 200);
  assert.deepEqual(f.data, FAKE_JPEG);
  // read-only: no write routes work on someone else's document
  assert.equal((await http('PUT', `/api/vault/docs/${docId}`, { bearer: dev.token, vault: tokenM, body: { title: 'hijack' } })).status, 404);
  assert.equal((await http('DELETE', `/api/vault/docs/${docId}`, { bearer: dev.token, vault: tokenM })).status, 404);
  assert.equal((await http('GET', `/api/vault/files/${fileId}`, { bearer: dev.token, vault: tokenM })).status, 404, 'not through the owner routes');
  // revoke
  assert.equal((await http('DELETE', `/api/vault/docs/${docId}/share/${member.id}`, { cookie: cookieA, vault: tokenA })).status, 200);
  assert.equal((await http('GET', '/api/vault/shared', { bearer: dev.token, vault: tokenM })).data.docs.length, 0);
  assert.equal((await http('GET', `/api/vault/shared/${admin.id}/files/${fileId}`, { bearer: dev.token, vault: tokenM })).status, 404);
  const log = (await http('GET', '/api/vault/activity', { cookie: cookieA, vault: tokenA })).data.entries.map(e => e.action);
  for (const a of ['opened', 'added', 'viewed', 'shared', 'viewed_by_other', 'unshared', 'edited']) assert.ok(log.includes(a), `activity has "${a}"`);
  const devLabels = (await http('GET', '/api/vault/activity', { cookie: cookieA, vault: tokenA })).data.entries.map(e => e.device);
  assert.ok(devLabels.includes('Web') && devLabels.includes('Minal phone') === false, 'the owner log names the device of the owner’s own actions');
});

test('export: a PDF only with a fresh single-use proof', async () => {
  const token = await unlockWeb(cookieA, admin.password);
  // a new document with a real (tiny, fake) PNG — the earlier one holds a synthetic JPEG that no PDF library can embed
  const png = await upload(cookieA, token, FAKE_PNG, 'image/png');
  const state = (await http('GET', '/api/vault', { cookie: cookieA, vault: token })).data;
  const made = await http('POST', '/api/vault/docs', { cookie: cookieA, vault: token, body: { personId: state.people[0].id, type: 'other', title: 'Export test', files: [{ id: png.data.id, side: 'front', mime: 'image/png', size: FAKE_PNG.length }] } });
  const docId = made.data.id;
  assert.equal((await http('GET', `/api/vault/docs/${docId}/export.pdf`, { cookie: cookieA, vault: token })).status, 401, 'no fresh proof');
  assert.equal((await http('GET', `/api/vault/docs/${docId}/export.pdf`, { cookie: cookieA, vault: token, exportToken: token })).status, 401, 'an ordinary unlock token is not an export proof');
  const proof = await unlockWeb(cookieA, admin.password, 'export');
  const pdf = await http('GET', `/api/vault/docs/${docId}/export.pdf`, { cookie: cookieA, vault: token, exportToken: proof });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await http('GET', `/api/vault/docs/${docId}/export.pdf`, { cookie: cookieA, vault: token, exportToken: proof })).status, 401, 'single use');
});

test('delete removes the document and its encrypted file', async () => {
  const token = await unlockWeb(cookieA, admin.password);
  assert.equal((await http('DELETE', `/api/vault/docs/${docId}`, { cookie: cookieA, vault: token })).status, 200);
  assert.equal(fs.existsSync(path.join(ARCHIVE, 'users', admin.id, '_vault', `${fileId}.bin`)), false);
  assert.equal((await http('GET', `/api/vault/files/${fileId}`, { cookie: cookieA, vault: token })).status, 404);
});

test('backup copies the encrypted blobs as they are', async () => {
  const { createVault } = require('./vault');
  const v = createVault({ archivePath: ARCHIVE, configDir: CONFIG_DIR, users, logger: { error() {}, warn() {} } });
  const dest = v.backup();
  assert.ok(dest && fs.existsSync(path.join(dest, admin.id, 'vault.json.enc')));
  assert.deepEqual(fs.readFileSync(path.join(dest, admin.id, 'vault.json.enc')), fs.readFileSync(path.join(ARCHIVE, 'users', admin.id, '_vault', 'vault.json.enc')));
});

test('.gitignore and the pre-commit hook block the key and vault data', () => {
  const ignore = fs.readFileSync(path.join(__dirname, '.gitignore'), 'utf8');
  for (const pat of ['vault.key', '_vault/', 'vault.json.enc']) assert.ok(ignore.includes(pat), `.gitignore has ${pat}`);
  const hook = fs.readFileSync(path.join(__dirname, '.githooks', 'pre-commit'), 'utf8');
  assert.match(hook, /vault\\?\.key/);
  assert.match(hook, /_vault/);
});

test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* best effort */ } });
