'use strict';
// iPhone support tests (2.15.0): Apple Shortcut capture key, Web Push, and the "never the Vault" rules.
// Run from a folder with node_modules (the backend copy):  node --test ios.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-ios-test-'));
const users = {
  CONFIG_DIR,
  getUser: id => (id === 'u_aaaaaaaa' ? { id, username: 'minal' } : null),
  logEvent: () => {},
};

function fakeContexts(notesByUser = {}) {
  const captured = [];
  return {
    captured,
    get: id => ({
      quick: {
        captureTyped: async (b) => { captured.push({ id, b }); return { status: 200, body: { id: 'qn_1', title: `Note: ${b.body.slice(0, 20)}` } }; },
        store: { list: () => notesByUser[id] || [] },
      },
      getSettings: () => ({}),
    }),
  };
}

async function serve(app) {
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

// ── Apple Shortcut capture ────────────────────────────────────────────────────────────────────
test('shortcut: a capture key adds a note through the normal pipeline; wrong / missing keys are refused', async () => {
  const { createShortcut } = require('./shortcut');
  const ctx = fakeContexts();
  const sc = createShortcut({ users, contexts: ctx, clientIp: () => '1.2.3.4' });
  const app = express(); app.use(express.json());
  sc.registerPublic(app);
  app.use((req, _res, next) => { req.user = { id: 'u_aaaaaaaa' }; next(); });
  sc.registerPrivate(app);
  const { base, close } = await serve(app);
  try {
    // no key yet
    assert.equal((await post(`${base}/api/shortcut/capture`, { text: 'milk' })).status, 401);
    // make a key (shown once)
    const made = await (await post(`${base}/api/shortcut/key`, {})).json();
    assert.match(made.key, /^pak_[A-Za-z0-9_-]{20,}$/);
    const file = fs.readFileSync(path.join(CONFIG_DIR, 'shortcut-keys.json'), 'utf8');
    assert.ok(!file.includes(made.key), 'the raw key is never stored');
    const status = await (await fetch(`${base}/api/shortcut`)).json();
    assert.equal(status.hasKey, true);
    assert.ok(!JSON.stringify(status).includes(made.key), 'status never returns the key');
    // use it (header and Bearer)
    const ok = await post(`${base}/api/shortcut/capture`, { text: 'buy milk and eggs' }, { 'x-capture-key': made.key });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).saved, true);
    assert.equal(ctx.captured.at(-1).id, 'u_aaaaaaaa');
    assert.equal(ctx.captured.at(-1).b.source, 'shortcut');
    assert.equal((await post(`${base}/api/shortcut/capture`, { text: 'x' }, { authorization: `Bearer ${made.key}` })).status, 200);
    // wrong key, empty text
    assert.equal((await post(`${base}/api/shortcut/capture`, { text: 'x' }, { 'x-capture-key': 'pak_' + 'A'.repeat(32) })).status, 401);
    assert.equal((await post(`${base}/api/shortcut/capture`, { text: '   ' }, { 'x-capture-key': made.key })).status, 400);
    // the key opens nothing else: it is not a session, not a device token (other routes need the app's auth guard)
    assert.equal(sc.ownerOf(made.key), 'u_aaaaaaaa');
    // revoke
    await fetch(`${base}/api/shortcut/key`, { method: 'DELETE' });
    assert.equal((await post(`${base}/api/shortcut/capture`, { text: 'x' }, { 'x-capture-key': made.key })).status, 401);
  } finally { close(); }
});

test('shortcut: wrong keys are rate limited per address', async () => {
  const { createShortcut } = require('./shortcut');
  const sc = createShortcut({ users, contexts: fakeContexts(), clientIp: () => '9.9.9.9' });
  const app = express(); app.use(express.json()); sc.registerPublic(app);
  const { base, close } = await serve(app);
  try {
    const codes = [];
    for (let i = 0; i < 14; i++) codes.push((await post(`${base}/api/shortcut/capture`, { text: 'x' }, { 'x-capture-key': 'pak_' + 'B'.repeat(30) })).status);
    assert.ok(codes.includes(429), `got ${codes.join(',')}`);
  } finally { close(); }
});

// ── Web Push ──────────────────────────────────────────────────────────────────────────────────────────────
function fakeWebpush() {
  const sent = [];
  return {
    sent,
    generateVAPIDKeys: () => ({ publicKey: 'BPUBLIC' + 'x'.repeat(80), privateKey: 'PRIVATE' + 'y'.repeat(30) }),
    setVapidDetails: () => {},
    sendNotification: async (sub, payload, opts) => { sent.push({ sub, payload: JSON.parse(payload), opts }); },
  };
}

test('push: VAPID keys are made once (0600) and never returned; endpoints must be real push services', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-push-'));
  const u = { ...users, CONFIG_DIR: dir };
  const { createWebPush } = require('./webpush');
  const w1 = createWebPush({ users: u, contexts: fakeContexts(), webpush: fakeWebpush() });
  const w2 = createWebPush({ users: u, contexts: fakeContexts(), webpush: fakeWebpush() });
  assert.equal(w1.publicKey, w2.publicKey, 'the same keys after a restart');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'vapid.json')).mode & 0o777, 0o600);
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 'u_aaaaaaaa' }; next(); });
  w1.registerPrivate(app);
  const { base, close } = await serve(app);
  try {
    const info = await (await fetch(`${base}/api/push`)).json();
    assert.equal(info.publicKey, w1.publicKey);
    assert.ok(!JSON.stringify(info).includes('PRIVATE'), 'the private key is never returned');
    const bad = await post(`${base}/api/push/subscribe`, { subscription: { endpoint: 'https://evil.example.com/x', keys: { p256dh: 'a', auth: 'b' } } });
    assert.equal(bad.status, 400);
    const http = await post(`${base}/api/push/subscribe`, { subscription: { endpoint: 'http://web.push.apple.com/x', keys: { p256dh: 'a', auth: 'b' } } });
    assert.equal(http.status, 400);
    const good = await post(`${base}/api/push/subscribe`, { subscription: { endpoint: 'https://web.push.apple.com/abc123', keys: { p256dh: 'p', auth: 'q' } } });
    assert.equal(good.status, 200);
  } finally { close(); }
});

test('push: a due reminder is pushed once; shared-note changes reach the other person; nothing links to the Vault', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-push-'));
  const u = { ...users, CONFIG_DIR: dir };
  const wp = fakeWebpush();
  const now = Date.parse('2026-12-03T15:00:00Z');
  const notes = { u_aaaaaaaa: [
    { id: 'qn_due', type: 'reminder', title: 'Call the dentist', dueDate: '2026-12-03T14:55:00Z', content: '' },
    { id: 'qn_future', type: 'reminder', title: 'Later', dueDate: '2026-12-03T18:00:00Z' },
    { id: 'qn_old', type: 'reminder', title: 'Ancient', dueDate: '2026-12-01T10:00:00Z' },
    { id: 'qn_done', type: 'reminder', title: 'Done already', dueDate: '2026-12-03T14:58:00Z', reminderDone: true },
  ] };
  const { createWebPush } = require('./webpush');
  const w = createWebPush({ users: u, contexts: fakeContexts(notes), webpush: wp });
  fs.writeFileSync(path.join(dir, 'push-subs.json'), JSON.stringify({ u_aaaaaaaa: [{ endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'p', auth: 'a' } }] }));
  assert.equal(await w.tick(now), 1);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(wp.sent.length, 1);
  assert.match(wp.sent[0].payload.title, /Call the dentist/);
  assert.equal(wp.sent[0].payload.url, '/quick/qn_due');
  assert.equal(await w.tick(now + 60_000), 0, 'not pushed twice');
  // shared change: only the OTHER person is told
  fs.writeFileSync(path.join(dir, 'push-subs.json'), JSON.stringify({ u_aaaaaaaa: [{ endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'p', auth: 'a' } }] }));
  wp.sent.length = 0;
  w.noteChanged({ ownerId: 'u_bbbbbbbb', audience: ['u_aaaaaaaa'], note: { id: 'qn_list', title: 'Groceries' }, recent: { by: 'u_bbbbbbbb', byName: 'Sunny' } });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(wp.sent.length, 1);
  assert.match(wp.sent[0].payload.title, /Sunny updated a shared note/);
  w.noteChanged({ ownerId: 'u_bbbbbbbb', audience: ['u_aaaaaaaa'], note: { id: 'qn_list', title: 'Groceries' }, recent: { by: 'u_aaaaaaaa', byName: 'Minal' } });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(wp.sent.length, 1, 'you are not notified about your own change');
  // never the Vault
  await assert.rejects(() => w.notify('u_aaaaaaaa', { title: 'x', url: '/vault' }), /Vault/);
});

test('push + shortcut never touch the Vault (structural)', () => {
  for (const f of ['webpush.js', 'shortcut.js']) {
    const src = fs.readFileSync(path.join(__dirname, f), 'utf8').split('\n').filter(l => !l.trim().startsWith('//')).join('\n');
    assert.ok(!/require\(['"]\.\/(vault|vaultCrypto)['"]\)/.test(src), `${f} must not import the vault`);
    assert.ok(!/_vault|vault\.key/i.test(src.replace(/Notifications never link into the Vault/, '')), `${f} must not read vault data`);
  }
});

// ── Vault on the web: Face ID route shape ───────────────────────────────────────────────────────────────────
test('passkey unlock: only passkeys with user verification, single-use challenges, from the web (not the app)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'passkeys.js'), 'utf8');
  assert.match(src, /userVerification: 'required'/);
  assert.ok(!/requireUserVerification: false/.test(src), 'every passkey check requires user verification');
  const vsrc = fs.readFileSync(path.join(__dirname, 'vault.js'), 'utf8');
  assert.match(vsrc, /\/api\/vault\/unlock\/webauthn/);
  assert.match(vsrc, /if \(req\.device \|\| !passkeys\) return res\.status\(403\)/);
});
