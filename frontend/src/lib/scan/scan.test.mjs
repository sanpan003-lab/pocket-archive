// node --test src/lib/scan/scan.test.mjs  (the pure geometry of the web scanner; OpenCV itself is exercised in the browser tests)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// scanEngine.js imports the OpenCV file with ?url (a bundler feature), so the pure helpers are loaded from its source text
const src = fs.readFileSync(new URL('./scanEngine.js', import.meta.url), 'utf8').replace(/^import .*\?url';$/m, "const cvUrl = '';");
const mod = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
const { orderCorners, quadOk, quadShift, shrinkQuad } = mod;

test('corners are ordered top-left, top-right, bottom-right, bottom-left whatever order they arrive in', () => {
  const q = [{ x: 0.9, y: 0.9 }, { x: 0.1, y: 0.1 }, { x: 0.1, y: 0.9 }, { x: 0.9, y: 0.1 }];
  assert.deepEqual(orderCorners(q), [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }]);
});

test('a usable outline is big enough and not degenerate', () => {
  const big = [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }];
  assert.equal(quadOk(big), true);
  assert.equal(quadOk([{ x: 0.4, y: 0.4 }, { x: 0.5, y: 0.4 }, { x: 0.5, y: 0.5 }, { x: 0.4, y: 0.5 }]), false, 'too small');
  assert.equal(quadOk([{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.12 }, { x: 0.1, y: 0.12 }]), false, 'a sliver');
  assert.equal(quadOk(null), false);
});

test('holding still = the corners barely move between checks', () => {
  const a = [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }];
  assert.ok(quadShift(a, a.map(p => ({ x: p.x + 0.005, y: p.y }))) < 0.03);
  assert.ok(quadShift(a, a.map(p => ({ x: p.x + 0.1, y: p.y }))) > 0.03);
  assert.equal(quadShift(null, a), 1);
});

test('shrinking pulls the corners toward the middle (drops the desk rim)', () => {
  const a = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  const s = shrinkQuad(a, 0.9);
  assert.ok(Math.abs(s[0].x - 0.05) < 1e-9 && Math.abs(s[2].y - 0.95) < 1e-9);
});

test('privacy: the scanner never stores a picture (no IndexedDB / localStorage / cache writes) and the Vault flag never reaches the network layer', () => {
  const dir = new URL('../../components/scan/', import.meta.url);
  for (const f of ['ScannerModal.jsx', 'ScannerHost.jsx']) {
    const code = fs.readFileSync(new URL(f, dir), 'utf8');
    assert.ok(!/indexedDB|localStorage|sessionStorage|caches\.|navigator\.storage/.test(code), `${f} must keep pictures in memory only`);
    assert.ok(!/\/api\/|axios|fetch\(/.test(code), `${f} makes no network calls (the caller uploads)`);
  }
  const engine = fs.readFileSync(new URL('./scanEngine.js', import.meta.url), 'utf8');
  assert.ok(!/indexedDB|localStorage|sessionStorage|caches\./.test(engine));
});
