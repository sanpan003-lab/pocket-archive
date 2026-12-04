// Apple Shortcut / Siri capture (2.15.0): "Add to Pocket" — dictate, POST the text with a capture key.
//
//   CONFIG_DIR/shortcut-keys.json  { [userId]: { hash, prefix, createdAt, lastUsedAt, uses } }   (only a SHA-256 of the key)
//
// A capture key can do ONE thing: add a note for its owner through the normal quick-capture pipeline. It cannot read
// anything, cannot open the Vault, and is not a login. The key is shown once when created; it is never logged and
// only its hash (and the first characters, to recognise it) are stored. Revoke it any time in Settings → iPhone.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_TEXT = 4000;
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');

function createShortcut({ users, contexts, clientIp = req => req.ip }) {
  const FILE = path.join(users.CONFIG_DIR, 'shortcut-keys.json');
  const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } };
  const write = data => {
    const tmp = `${FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
  };

  const buckets = new Map();
  const limited = (key, max, windowMs) => {
    const t = Date.now();
    const hits = (buckets.get(key) || []).filter(x => t - x < windowMs);
    hits.push(t);
    buckets.set(key, hits);
    return hits.length > max;
  };
  setInterval(() => { const t = Date.now(); for (const [k, v] of buckets) if (!v.some(x => t - x < 3_600_000)) buckets.delete(k); }, 600_000).unref?.();

  const keyFrom = req => {
    const h = String(req.get('x-capture-key') || '').trim();
    if (h) return h;
    const m = /^Bearer\s+(pak_\S+)$/i.exec(String(req.get('authorization') || ''));
    return m ? m[1] : '';
  };
  const ownerOf = raw => {
    if (!/^pak_[A-Za-z0-9_-]{20,80}$/.test(raw)) return null;
    const h = sha(raw);
    const all = read();
    for (const [userId, e] of Object.entries(all)) {
      if (e.hash.length === h.length && crypto.timingSafeEqual(Buffer.from(e.hash), Buffer.from(h))) return { userId, all };
    }
    return null;
  };

  // Public: the Shortcut calls this (no cookie). Registered before the blanket auth guard.
  function registerPublic(app) {
    app.post('/api/shortcut/capture', async (req, res) => {
      const ip = clientIp(req);
      if (limited(`ip:${ip}`, 60, 10 * 60_000)) return res.status(429).json({ error: 'Too many requests — try again in a few minutes.' });
      const raw = keyFrom(req);
      const hit = ownerOf(raw);
      if (!hit) {
        if (limited(`bad:${ip}`, 10, 10 * 60_000)) return res.status(429).json({ error: 'Too many wrong keys — try again later.' });
        return res.status(401).json({ error: 'That capture key isn’t valid. Make a new one in Settings → iPhone.' });
      }
      if (limited(`key:${hit.userId}`, 30, 60_000)) return res.status(429).json({ error: 'Slow down a little — try again in a minute.' });
      const user = users.getUser(hit.userId);
      if (!user || user.disabled) return res.status(401).json({ error: 'This account can’t capture right now.' });
      const text = String(req.body?.text ?? req.body?.body ?? '').replace(/\u0000/g, '').trim().slice(0, MAX_TEXT);
      if (!text) return res.status(400).json({ error: 'Nothing to add — say something first.' });
      try {
        const ctx = contexts.get(hit.userId);
        const r = await ctx.quick.captureTyped({ body: text, source: 'shortcut', aiOrganize: true, clientId: typeof req.body?.clientId === 'string' ? req.body.clientId : undefined, capturedAt: req.body?.capturedAt }, req);
        if (r.status >= 400) return res.status(r.status).json({ error: r.body?.error || 'Couldn’t add that' });
        const e = hit.all[hit.userId];
        e.lastUsedAt = new Date().toISOString();
        e.uses = (e.uses || 0) + 1;
        write(hit.all);
        // Short, speakable answer for the Shortcut ("Show result" / "Speak text")
        const title = String(r.body?.title || r.body?.note?.title || '').slice(0, 120);
        res.json({ ok: true, saved: true, title, message: title ? `Added to Pocket: ${title}` : 'Added to Pocket' });
      } catch (err) {
        console.error('[shortcut] capture failed:', err.message);
        res.status(500).json({ error: 'Couldn’t add that — try again.' });
      }
    });
  }

  // Signed in (web session): see / make / revoke the key. Not available to the app-locked capture token.
  function registerPrivate(app) {
    const notCapture = (req, res, next) => (req.device?.scope === 'capture' ? res.status(403).json({ error: 'Not available while the app is locked', locked: true }) : next());
    const status = userId => {
      const e = read()[userId];
      return e ? { hasKey: true, prefix: e.prefix, createdAt: e.createdAt, lastUsedAt: e.lastUsedAt || null, uses: e.uses || 0 } : { hasKey: false };
    };
    app.get('/api/shortcut', notCapture, (req, res) => { res.set('Cache-Control', 'no-store'); res.json(status(req.user.id)); });
    app.post('/api/shortcut/key', notCapture, (req, res) => {
      const raw = `pak_${crypto.randomBytes(24).toString('base64url')}`;
      const all = read();
      all[req.user.id] = { hash: sha(raw), prefix: raw.slice(0, 8), createdAt: new Date().toISOString(), lastUsedAt: null, uses: 0 };
      write(all);
      users.logEvent?.('shortcut_key_created', { userId: req.user.id, ip: clientIp(req) });
      res.set('Cache-Control', 'no-store');
      res.json({ key: raw, ...status(req.user.id) }); // the only time the key is shown
    });
    app.delete('/api/shortcut/key', notCapture, (req, res) => {
      const all = read();
      delete all[req.user.id];
      write(all);
      users.logEvent?.('shortcut_key_removed', { userId: req.user.id, ip: clientIp(req) });
      res.json({ success: true });
    });
  }

  function removeUser(userId) { const all = read(); if (all[userId]) { delete all[userId]; write(all); } }

  return { registerPublic, registerPrivate, removeUser, ownerOf: raw => ownerOf(raw)?.userId || null };
}

module.exports = { createShortcut };
