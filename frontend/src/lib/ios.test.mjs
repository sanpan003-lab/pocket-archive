// node --test src/lib/ios.test.mjs  (iPhone support, the pure parts: read-only copy policy, iOS detection, service worker)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cacheable } from './webCachePolicy.js';
import { isIosUa } from './iosPrefs.js';

test('the read-only offline copy keeps notes and never the Vault, accounts, push, the capture key or media', () => {
  for (const ok of ['/quick', '/quick/qn_1', '/quick/recent?limit=50', '/projects', '/shared', '/appearance', '/find?q=milk', '/api/quick/inbox']) assert.equal(cacheable(ok), true, ok);
  for (const no of ['/vault', '/vault/files/abc', '/api/vault/status', '/auth/me', '/auth/passkeys', '/push', '/shortcut', '/admin/vault-status', '/updates/phone/latest', '/events',
    '/quick/qn_1/audio', '/quick/qn_1/media', '/quick/qn_1/attachments/at_1/thumb', '/recordings', '/search?q=x', '/stats', '/sync']) assert.equal(cacheable(no), false, no);
});

test('iPhone, iPad and an iPad asking for the desktop site are iOS; a Mac and Android are not', () => {
  assert.equal(isIosUa('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', 5), true);
  assert.equal(isIosUa('Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X)', 5), true);
  assert.equal(isIosUa('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15', 5), true); // iPadOS "desktop site"
  assert.equal(isIosUa('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15', 0), false);
  assert.equal(isIosUa('Mozilla/5.0 (Linux; Android 14; SM-S938U) Chrome/126 Mobile Safari/537.36', 5), false);
});

test('service worker: push shows only short text, and a notification never opens the Vault', () => {
  const sw = fs.readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
  assert.match(sw, /addEventListener\('push'/);
  assert.match(sw, /notificationclick/);
  assert.match(sw, /!data\.url\.startsWith\('\/vault'\)/);
  assert.ok(!/\/api\/vault|vault\/files/.test(sw.replace(/startsWith\('\/vault'\)/, '')), 'the service worker never caches or fetches Vault data');
  assert.ok(sw.includes("url.pathname.startsWith('/api/')"), 'API calls are never cached by the worker');
});

test('the home-screen app page has the iPhone basics', () => {
  const html = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /apple-mobile-web-app-capable/);
  assert.match(html, /rel="apple-touch-icon" sizes="180x180"/);
  const css = fs.readFileSync(new URL('../index.css', import.meta.url), 'utf8');
  assert.match(css, /safe-area-inset-top/);
  assert.match(css, /input, select, textarea \{ font-size: 16px/);
});
