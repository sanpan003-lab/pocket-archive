// node --test quickCapture.test.js — classification fallback + list detection pipeline.
// Temp archive + stubbed AI only: never touches the real archive, never calls a model, never reads keys.
// (Needs the repo's node_modules: run `npm ci` first or set NODE_PATH.)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { createQuickCapture, _internal } = require('./quickCapture');

const cls = (over) => ({
  type: 'note', title: 'x', start: null, end: null, allDay: false, location: null, dueDate: null,
  linkedRecordingId: null, linkConfidence: 0, items: [], place: null, trigger: null, content: '',
  spokenConfirmation: 'Saved', action: 'create', targetId: '', targetType: null, targetName: '',
  explicitTarget: false, confidence: 0.9, addItems: [], removeItems: [], changes: { start: '', end: '', title: '', location: '' },
  appendText: '', alsoProjectId: '', newProjectName: '', geoWhen: '', geoPlace: '', geoPlaceId: '',
  phoneAction: { kind: '', time: '', label: '', repeat: [], seconds: 0, place: '', to: '', text: '', on: false, durationMinutes: 0, appName: '', extraContent: false },
  ...over,
});

async function boot(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-test-'));
  const qc = createQuickCapture({
    archivePath: dir,
    getConfig: () => ({}), saveConfig: () => {},
    getRecentRecordings: () => [], getRecordingTitle: () => null, recordingExists: () => false,
    calendarId: () => null,
    retryDelayMs: 0,
    ...opts,
  });
  const app = express();
  app.use(express.json());
  qc.register(app);
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  const read = id => qc.store.read(id);
  return { qc, base, post, read, close: () => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

// ── classifyWithRetry ─────────────────────────────────────────────────────────
test('classifyWithRetry: succeeds on the 2nd attempt after a transient failure', async () => {
  let calls = 0;
  const out = await _internal.classifyWithRetry({}, { classifyFn: async () => { if (++calls === 1) throw new Error('503 overloaded'); return { ok: true }; }, delayMs: 0 });
  assert.deepStrictEqual(out, { ok: true });
  assert.strictEqual(calls, 2);
});

test('classifyWithRetry: throws after exactly 2 attempts', async () => {
  let calls = 0;
  await assert.rejects(_internal.classifyWithRetry({}, { classifyFn: async () => { calls++; throw new Error('timeout'); }, delayMs: 0 }), /timeout/);
  assert.strictEqual(calls, 2);
});

// ── the 3 transcripts: the prompt must teach list detection without the word "list"; pipeline keeps the checklist ──
test('classifier prompt covers list detection without the word "list" and "add … to groceries"', () => {
  const p = _internal.CLASSIFY_SYSTEM;
  assert.match(p, /even when nobody says "list"/);
  assert.match(p, /we need milk, eggs and bananas/);
  assert.match(p, /add tomatoes and onions to groceries/);
});

const voiceCases = [
  ['grocery list milk eggs bread', cls({ type: 'errand', title: 'Groceries', items: ['Milk', 'Eggs', 'Bread'] }), ['Milk', 'Eggs', 'Bread']],
  ['we need milk, eggs and bananas', cls({ type: 'errand', title: 'Groceries', items: ['Milk', 'Eggs', 'Bananas'] }), ['Milk', 'Eggs', 'Bananas']],
];
for (const [transcript, c, expected] of voiceCases) {
  for (const plan of ['full', 'lite']) {
    test(`voice "${transcript}" (${plan}) → checklist`, async () => {
      const t = await boot({ classifyFn: async () => c, transcribeFn: async () => transcript });
      try {
        const { qc } = t;
        const note = await runVoice(t, transcript);
        assert.strictEqual(note.type, 'errand');
        assert.strictEqual(note.status, 'ok');
        assert.deepStrictEqual(note.items.map(i => i.text), expected);
        assert.ok(!note.organizeFailed);
      } finally { t.close(); }
    });
  }
}

// Voice goes in through multipart upload; build one by hand (no extra deps).
async function runVoice(t, transcript) {
  const base = t.baseUrl || null; // unused: we call the pipeline through the capture route below
  const boundary = '----t' + Date.now();
  const parts = [
    `--${boundary}\r\nContent-Disposition: form-data; name="clientId"\r\n\r\nc-${Math.random().toString(36).slice(2)}\r\n`,
    `--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="a.m4a"\r\nContent-Type: audio/mp4\r\n\r\n`,
  ];
  const body = Buffer.concat([Buffer.from(parts.join('')), Buffer.alloc(2048, 1), Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const res = await fetch(t.base + '/api/quick/capture', { method: 'POST', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, body });
  const j = await res.json();
  assert.ok(res.status < 300, JSON.stringify(j));
  return t.read(j.note.id);
}

test('"add tomatoes and onions to groceries" appends to an existing grocery list (smart append)', async () => {
  let n = 0;
  const t = await boot({
    classifyFn: async ({ candidates }) => {
      if (++n === 1) return cls({ type: 'errand', title: 'Groceries', items: ['Milk'] });
      const id = /(qn_\w+)/.exec(candidates)?.[1] || '';
      return cls({ type: 'errand', title: 'Groceries', items: ['Tomatoes', 'Onions'], action: 'append', targetId: id, targetType: 'errand', explicitTarget: true, targetName: 'groceries', confidence: 0.9, addItems: ['Tomatoes', 'Onions'] });
    },
  });
  try {
    const first = await t.post('/api/quick/text', { items: ['Milk'] });
    assert.strictEqual(first.status, 200);
    const second = await t.post('/api/quick/text', { body: 'add tomatoes and onions to groceries' });
    assert.strictEqual(second.status, 200);
    const list = t.read(first.body.note.id);
    assert.deepStrictEqual(list.items.map(i => i.text), ['Milk', 'Tomatoes', 'Onions']);
  } finally { t.close(); }
});

// ── failure fallback ──────────────────────────────────────────────────────────
for (const plan of ['full', 'lite']) {
  test(`typed note (${plan}): first attempt fails, retry succeeds → organized, no badge`, async () => {
    let calls = 0;
    const t = await boot({ classifyFn: async () => { if (++calls === 1) throw new Error('503'); return cls({ type: 'errand', title: 'Groceries', items: ['Milk', 'Eggs'] }); } });
    try {
      const r = await t.post('/api/quick/text', { body: 'we need milk and eggs' });
      const note = t.read(r.body.note.id);
      assert.strictEqual(calls, 2);
      assert.strictEqual(note.status, 'ok');
      assert.ok(!note.organizeFailed);
    } finally { t.close(); }
  });

  test(`typed note (${plan}): both attempts fail → needs_review + "Couldn't organize" badge, text kept`, async () => {
    let calls = 0;
    const t = await boot({ classifyFn: async () => { calls++; throw new Error('timeout'); } });
    try {
      const r = await t.post('/api/quick/text', { body: 'we need milk, eggs and bananas' });
      const note = t.read(r.body.note.id);
      assert.strictEqual(calls, 2);
      assert.strictEqual(note.status, 'needs_review');
      assert.strictEqual(note.organizeFailed, true);
      assert.match(note.error, /timeout/);
      assert.match(note.content + note.title, /milk, eggs and bananas/);
      assert.strictEqual(r.body.confirmation.text, "Couldn't organize — tap to retry");
    } finally { t.close(); }
  });

  test(`voice (${plan}): both attempts fail → transcript kept, badge flagged, then retry fixes it`, async () => {
    let fail = true, calls = 0;
    const t = await boot({
      transcribeFn: async () => 'milk eggs bread',
      classifyFn: async () => { calls++; if (fail) throw new Error('503'); return cls({ type: 'errand', title: 'Groceries', items: ['Milk', 'Eggs', 'Bread'] }); },
    });
    try {
      const note = await runVoice(t, 'milk eggs bread');
      assert.strictEqual(calls, 2);
      assert.strictEqual(note.status, 'needs_review');
      assert.strictEqual(note.organizeFailed, true);
      assert.strictEqual(note.transcript, 'milk eggs bread');
      fail = false;
      const r = await t.post(`/api/quick/${note.id}/retry`, {});
      assert.strictEqual(r.status, 200);
      const fixed = t.read(note.id);
      assert.strictEqual(fixed.type, 'errand');
      assert.strictEqual(fixed.organizeFailed, false);
      assert.deepStrictEqual(fixed.items.map(i => i.text), ['Milk', 'Eggs', 'Bread']);
    } finally { t.close(); }
  });
}
