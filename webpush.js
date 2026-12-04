// Web Push (2.15.0): free notifications for the home-screen app on iPhone (iOS 16.4+) and for browsers.
// Standard Web Push with VAPID keys made and kept here — no Firebase, no account, no outside service except the
// browser vendor's own push relay (Apple / Google / Mozilla) that carries an END-TO-END ENCRYPTED message.
//
//   CONFIG_DIR/vapid.json       { publicKey, privateKey }     made once, mode 0600, never returned by any API
//   CONFIG_DIR/push-subs.json   { [userId]: [{ endpoint, keys, ua, createdAt, lastOkAt }] }
//   CONFIG_DIR/push-sent.json   { "<noteId>|<due>": epochMs }  (a reminder is pushed once)
//
// What may be sent: a reminder's title, and "<person> changed <note title>" for lists shared with you. NEVER anything
// from the Vault (there is no import of it here, and notify() refuses a /vault link) — a test checks both.

const fs = require('fs');
const path = require('path');

const ALLOWED_HOSTS = [/(^|\.)push\.apple\.com$/, /(^|\.)googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];
const MAX_SUBS_PER_USER = 10;
const REMINDER_WINDOW_MS = 15 * 60_000;   // a reminder that is more than 15 minutes late is not pushed
const TICK_MS = 30_000;

const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

function createWebPush({ users, contexts, clientIp = req => req.ip, webpush = require('web-push') }) {
  const dir = users.CONFIG_DIR;
  const VAPID = path.join(dir, 'vapid.json');
  const SUBS = path.join(dir, 'push-subs.json');
  const SENT = path.join(dir, 'push-sent.json');
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const writeJson = (f, data) => { const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(data, null, 2), { mode: 0o600 }); fs.renameSync(t, f); };

  let keys = readJson(VAPID, null);
  if (!keys?.publicKey || !keys?.privateKey) { keys = webpush.generateVAPIDKeys(); writeJson(VAPID, keys); }
  webpush.setVapidDetails('mailto:pocket-archive@example.com', keys.publicKey, keys.privateKey);

  const subsOf = userId => readJson(SUBS, {})[userId] || [];
  function saveSubs(userId, list) { const all = readJson(SUBS, {}); if (list.length) all[userId] = list; else delete all[userId]; writeJson(SUBS, all); }

  const validEndpoint = e => { try { const u = new URL(e); return u.protocol === 'https:' && ALLOWED_HOSTS.some(re => re.test(u.hostname)); } catch { return false; } };

  /** Send to every device of one user. Dead subscriptions (404 / 410) are removed. → number delivered */
  async function notify(userId, { title, body = '', url = '/', tag, urgent = false }) {
    if (/^\/?vault/i.test(String(url))) throw new Error('Notifications never link into the Vault');
    const subs = subsOf(userId);
    if (!subs.length) return 0;
    const payload = JSON.stringify({ title: clip(title, 80) || 'Pocket Archive', body: clip(body, 160), url: String(url).startsWith('/') ? url : '/', tag: clip(tag, 80) || undefined });
    let ok = 0;
    const dead = [];
    await Promise.all(subs.map(async s => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload, { TTL: 3600, urgency: urgent ? 'high' : 'normal' });
        s.lastOkAt = new Date().toISOString();
        ok++;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) dead.push(s.endpoint);
      }
    }));
    if (ok || dead.length) {
      const cur = subsOf(userId).filter(s => !dead.includes(s.endpoint)).map(s => { const m = subs.find(x => x.endpoint === s.endpoint); return m?.lastOkAt ? { ...s, lastOkAt: m.lastOkAt } : s; });
      saveSubs(userId, cur);
    }
    return ok;
  }

  // ── Reminders: the server pushes a timed reminder when it is due ─────────────────────────────────────────
  const dueMs = n => {
    const d = String(n.dueDate || '');
    if (!d) return null;
    if (d.includes('T')) { const t = Date.parse(d); return Number.isFinite(t) ? t : null; }
    // a date with no time: 9:00 in New York that day (the same zone the rest of the server uses)
    const guess = Date.parse(`${d}T09:00:00-05:00`);
    return Number.isFinite(guess) ? guess + (isDst(guess) ? -3600_000 : 0) : null;
  };
  const isDst = ms => new Date(ms).toLocaleString('en-US', { timeZone: 'America/New_York', timeZoneName: 'short' }).includes('EDT');
  const active = n => n.type === 'reminder' && n.dueDate && !n.reminderDone && !n.undone && !n.hidden && !n.cancelled && n.status !== 'pending_decision' && n.trigger !== 'arrival';

  async function tick(now = Date.now()) {
    const all = readJson(SUBS, {});
    const ids = Object.keys(all);
    if (!ids.length) return 0;
    const sent = readJson(SENT, {});
    let changed = false, count = 0;
    for (const [k, t] of Object.entries(sent)) if (now - t > 7 * 86400_000) { delete sent[k]; changed = true; }
    for (const id of ids) {
      let notes = [];
      try { notes = contexts.get(id).quick.store.list(); } catch { continue; }
      for (const n of notes) {
        if (!active(n)) continue;
        const due = dueMs(n);
        if (due == null || due > now || now - due > REMINDER_WINDOW_MS) continue;
        const key = `${n.id}|${n.dueDate}`;
        if (sent[key]) continue;
        sent[key] = now; changed = true;
        count++;
        notify(id, { title: `⏰ ${clip(n.title, 70) || 'Reminder'}`, body: n.content ? clip(n.content, 120) : 'Reminder', url: `/quick/${n.id}`, tag: `rem:${n.id}`, urgent: true }).catch(() => {});
      }
    }
    if (changed) writeJson(SENT, sent);
    return count;
  }
  let timer = null;
  function start() { if (!timer) { timer = setInterval(() => tick().catch(() => {}), TICK_MS); timer.unref?.(); } }
  function stop() { clearInterval(timer); timer = null; }

  // ── Lists shared with you: someone else changed a note ─────────────────────────────────────────────────────────
  const inQuiet = (st, d = new Date()) => {
    if (!st?.quietStart || !st?.quietEnd) return false;
    const hm = d.toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' });
    return st.quietStart <= st.quietEnd ? (hm >= st.quietStart && hm < st.quietEnd) : (hm >= st.quietStart || hm < st.quietEnd);
  };
  function noteChanged({ ownerId, audience = [], note, recent }) {
    if (!recent?.by || !note) return;
    const who = clip(recent.byName, 40) || 'Someone';
    for (const uid of new Set([ownerId, ...audience])) {
      if (uid === recent.by || !subsOf(uid).length) continue;
      let st = {};
      try { st = contexts.get(uid).getSettings().notify || {}; } catch { /* defaults */ }
      if (st.mode === 'off' || inQuiet(st)) continue;
      notify(uid, { title: `${who} updated a shared note`, body: clip(note.title, 100), url: `/quick/${note.id}`, tag: `shared:${note.id}` }).catch(() => {});
    }
  }

  // ── Routes (signed in) ─────────────────────────────────────────────────────────────────────────────────────────
  function registerPrivate(app) {
    const notCapture = (req, res, next) => (req.device ? res.status(403).json({ error: 'The Android app has its own notifications' }) : next());
    app.get('/api/push', notCapture, (req, res) => {
      res.set('Cache-Control', 'no-store');
      res.json({ supported: true, publicKey: keys.publicKey, devices: subsOf(req.user.id).map(s => ({ endpointId: Buffer.from(s.endpoint).toString('base64url').slice(-12), ua: s.ua, createdAt: s.createdAt, lastOkAt: s.lastOkAt || null })) });
    });
    app.post('/api/push/subscribe', notCapture, (req, res) => {
      const sub = req.body?.subscription;
      if (!sub || !validEndpoint(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) return res.status(400).json({ error: 'That notification setup isn’t valid' });
      const list = subsOf(req.user.id).filter(s => s.endpoint !== sub.endpoint);
      list.push({ endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }, ua: clip(req.get('user-agent'), 120), createdAt: new Date().toISOString(), lastOkAt: null });
      saveSubs(req.user.id, list.slice(-MAX_SUBS_PER_USER));
      users.logEvent?.('push_subscribed', { userId: req.user.id, ip: clientIp(req) });
      res.json({ success: true });
    });
    app.post('/api/push/unsubscribe', notCapture, (req, res) => {
      const ep = String(req.body?.endpoint || '');
      saveSubs(req.user.id, subsOf(req.user.id).filter(s => s.endpoint !== ep));
      res.json({ success: true });
    });
    app.post('/api/push/test', notCapture, async (req, res) => {
      const n = await notify(req.user.id, { title: 'Pocket Archive', body: 'Notifications are on. Reminders will show up here.', url: '/', tag: 'test' });
      res.json({ sent: n });
    });
  }

  function removeUser(userId) { saveSubs(userId, []); }

  return { registerPrivate, notify, noteChanged, tick, start, stop, removeUser, publicKey: keys.publicKey };
}

module.exports = { createWebPush, _internal: { clip } };
