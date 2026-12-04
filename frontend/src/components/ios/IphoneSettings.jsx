import { useCallback, useEffect, useState } from 'react';
import { Smartphone, Bell, ScanFace, Mic, Copy, Check, Loader2, KeyRound, Trash2, Share, PlusSquare } from 'lucide-react';
import { isIos, isStandalone, passkeysSupported, platformAuthenticatorAvailable, addPasskey, defaultPasskeyName, passkeyError, faceIdWord } from '../../lib/passkeys';
import { pushBlocker, pushSupported, currentSubscription, enablePush, disablePush } from '../../lib/pushClient';
import { getPushInfo, testPush, getPasskeys, getShortcutInfo, makeShortcutKey, removeShortcutKey } from '../../lib/api';
import { webLockOn, setWebLock, rememberFaceId, hasFaceId } from '../../lib/iosPrefs';

const card = 'glass-panel p-5 sm:p-6 mb-4 scroll-mt-20';
const h2 = 'text-base font-bold text-navy-900 dark:text-white flex items-center gap-2';
const sub = 'text-sm text-navy-600 dark:text-white/60 mt-1';
const apiMsg = (err, fb) => err?.response?.data?.error || err?.message || fb;

function copy(text) { return navigator.clipboard?.writeText(text).then(() => true).catch(() => false) ?? Promise.resolve(false); }

function CopyButton({ text, label = 'Copy' }) {
  const [ok, setOk] = useState(false);
  return (
    <button type="button" className="btn-white text-xs" onClick={async () => { if (await copy(text)) { setOk(true); setTimeout(() => setOk(false), 2000); } }}>
      {ok ? <Check size={13} /> : <Copy size={13} />} {ok ? 'Copied' : label}
    </button>
  );
}

/** Settings → iPhone (2.15.0): home-screen app, notifications, Face ID, and the "Add to Pocket" Siri Shortcut */
export default function IphoneSettings() {
  return (
    <>
      <InstallSection />
      <NotificationsSection />
      <FaceIdSection />
      <ShortcutSection />
    </>
  );
}

function InstallSection() {
  const ios = isIos();
  const standalone = isStandalone();
  return (
    <section id="iphone-install" className={card} data-iphone-install="">
      <h2 className={h2}><Smartphone size={17} className="text-gold-500" /> Home Screen app</h2>
      {standalone
        ? <p className={sub}>You’re using Pocket Archive as an app. It opens full screen and keeps your last-synced notes for reading without a connection.</p>
        : (
          <>
            <p className={sub}>{ios ? 'Add Pocket Archive to your Home Screen so it opens like an app — and so notifications and Face ID work.' : 'You can install this as an app from your browser’s menu.'}</p>
            {ios && (
              <ol className="text-sm text-navy-700 dark:text-white/70 mt-3 space-y-1.5 list-decimal pl-5">
                <li>Open this page in <strong>Safari</strong>.</li>
                <li>Tap <Share size={13} className="inline -mt-0.5" /> <strong>Share</strong>, then <PlusSquare size={13} className="inline -mt-0.5" /> <strong>Add to Home Screen</strong> → <strong>Add</strong>.</li>
                <li>Open <strong>Pocket Archive</strong> from your Home Screen and sign in there.</li>
              </ol>
            )}
          </>
        )}
    </section>
  );
}

function NotificationsSection() {
  const [info, setInfo] = useState(null);
  const [sub, setSub] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const blocker = pushBlocker();

  const refresh = useCallback(async () => {
    setSub(await currentSubscription());
    try { setInfo(await getPushInfo()); } catch { setInfo(null); }
  }, []);
  useEffect(() => { const t = setTimeout(refresh, 0); return () => clearTimeout(t); }, [refresh]);

  async function turnOn() {
    setBusy('on'); setError(''); setMsg('');
    try { await enablePush(); await refresh(); setMsg('Notifications are on for this device.'); }
    catch (err) { setError(apiMsg(err, 'Couldn’t turn notifications on')); }
    finally { setBusy(''); }
  }
  async function turnOff() { setBusy('off'); setError(''); setMsg(''); try { await disablePush(); await refresh(); setMsg('Notifications are off for this device.'); } finally { setBusy(''); } }
  async function test() {
    setBusy('test'); setError(''); setMsg('');
    try { const r = await testPush(); setMsg(r.sent ? 'Sent — it should arrive in a few seconds.' : 'Nothing was sent: turn notifications on first.'); }
    catch (err) { setError(apiMsg(err, 'Couldn’t send a test')); }
    finally { setBusy(''); }
  }

  return (
    <section id="iphone-notifications" className={card} data-iphone-notifications="">
      <h2 className={h2}><Bell size={17} className="text-gold-500" /> Notifications</h2>
      <p className={sub}>Get reminders when they’re due, and a tap-to-open note when someone changes a list you share. Free — no extra account. Notifications never include anything from the Vault.</p>
      {blocker && <p className="text-sm mt-3 rounded-xl bg-amber-500/10 text-amber-800 dark:text-amber-200 px-3 py-2" data-push-blocker="">{blocker}</p>}
      <div className="flex flex-wrap gap-2 mt-3">
        {!sub
          ? <button type="button" className="btn-white text-sm" disabled={!!blocker || !pushSupported() || busy === 'on'} onClick={turnOn} data-push-enable="">{busy === 'on' ? <Loader2 size={14} className="animate-spin" /> : <Bell size={14} />} Turn on notifications</button>
          : (
            <>
              <button type="button" className="btn-white text-sm" disabled={busy === 'test'} onClick={test} data-push-test="">{busy === 'test' ? <Loader2 size={14} className="animate-spin" /> : <Bell size={14} />} Send a test</button>
              <button type="button" className="btn-ghost text-sm" disabled={busy === 'off'} onClick={turnOff}>Turn off</button>
            </>
          )}
      </div>
      {sub && <p className="text-xs text-navy-500 dark:text-white/50 mt-2" data-push-on="">On for this device{info?.devices?.length > 1 ? ` · ${info.devices.length} devices in all` : ''}.</p>}
      {msg && <p className="text-sm text-green-700 dark:text-green-400 mt-2" role="status">{msg}</p>}
      {error && <p className="text-sm text-red-600 dark:text-red-400 mt-2" role="alert">{error}</p>}
    </section>
  );
}

function FaceIdSection() {
  const [avail, setAvail] = useState(null);
  const [mine, setMine] = useState(null);       // how many passkeys the account has
  const [on, setOn] = useState(hasFaceId());
  const [lock, setLock] = useState(webLockOn());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const word = faceIdWord();

  useEffect(() => {
    platformAuthenticatorAvailable().then(setAvail);
    getPasskeys().then(l => setMine(l.length)).catch(() => setMine(null));
  }, []);

  async function enable() {
    setBusy(true); setError('');
    try { await addPasskey(defaultPasskeyName()); rememberFaceId(); setOn(true); setMine(n => (n || 0) + 1); }
    catch (err) { const m = passkeyError(err, 'Couldn’t set up Face ID'); if (m) setError(m); }
    finally { setBusy(false); }
  }
  function toggleLock(v) { setWebLock(v); setLock(v); }

  if (!passkeysSupported()) return null;
  return (
    <section id="iphone-faceid" className={card} data-iphone-faceid="">
      <h2 className={h2}><ScanFace size={17} className="text-gold-500" /> {isIos() ? 'Face ID' : 'Passkey'}</h2>
      <p className={sub}>Sign in, open the Vault and unlock the app with {word} instead of typing your password. Your password stays as the backup.</p>
      {avail === false && <p className="text-sm mt-3 text-amber-700 dark:text-amber-300">This device can’t verify you with {word} (turn it on in the phone’s Settings, or use a device that has it).</p>}
      {avail && !on && (
        <button type="button" className="btn-white text-sm mt-3" onClick={enable} disabled={busy} data-faceid-settings-enable="">{busy ? <Loader2 size={14} className="animate-spin" /> : <ScanFace size={14} />} Use {word} on this device</button>
      )}
      {on && <p className="text-sm text-green-700 dark:text-green-400 mt-3 flex items-center gap-1.5"><Check size={14} /> {word} is set up on this device.</p>}
      {mine != null && <p className="text-xs text-navy-500 dark:text-white/50 mt-1">{mine} passkey{mine === 1 ? '' : 's'} on your account (manage them in Account &amp; security).</p>}
      {on && (
        <label className="flex items-start gap-2.5 mt-4 cursor-pointer">
          <input type="checkbox" className="mt-1 w-5 h-5" checked={lock} onChange={e => toggleLock(e.target.checked)} data-weblock-toggle="" />
          <span className="text-sm text-navy-800 dark:text-white/80"><strong>Lock the app with {word}</strong><br /><span className="text-navy-500 dark:text-white/50">Ask {word} when you open Pocket Archive again after a short while. Needs a connection to unlock.</span></span>
        </label>
      )}
      {error && <p className="text-sm text-red-600 dark:text-red-400 mt-2" role="alert">{error}</p>}
    </section>
  );
}

function ShortcutSection() {
  const [info, setInfo] = useState(null);
  const [key, setKey] = useState('');     // shown ONCE after it is made; never stored here
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const origin = window.location.origin;
  const url = `${origin}/api/shortcut/capture`;

  useEffect(() => { getShortcutInfo().then(setInfo).catch(() => setInfo({ hasKey: false })); }, []);

  async function make() {
    if (info?.hasKey && !window.confirm('Make a new capture key? The old one stops working, so you’ll need to paste the new one into your Shortcut.')) return;
    setBusy(true); setError('');
    try { const r = await makeShortcutKey(); setKey(r.key); setInfo(r); } catch (err) { setError(apiMsg(err, 'Couldn’t make a key')); } finally { setBusy(false); }
  }
  async function remove() {
    if (!window.confirm('Turn off “Add to Pocket”? The Shortcut will stop working until you make a new key.')) return;
    setBusy(true); try { await removeShortcutKey(); setKey(''); setInfo({ hasKey: false }); } catch (err) { setError(apiMsg(err, 'Couldn’t remove it')); } finally { setBusy(false); }
  }

  return (
    <section id="iphone-shortcut" className={card} data-iphone-shortcut="">
      <h2 className={h2}><Mic size={17} className="text-gold-500" /> “Add to Pocket” with Siri</h2>
      <p className={sub}>Say “Hey Siri, Add to Pocket”, speak your note, and it’s saved like any other quick capture. Uses an Apple Shortcut you build once (about two minutes).</p>

      <h3 className="text-sm font-semibold text-navy-900 dark:text-white mt-4 flex items-center gap-1.5"><KeyRound size={14} /> Your capture key</h3>
      <p className="text-xs text-navy-500 dark:text-white/50 mt-0.5">The key can only <strong>add notes</strong> for you. It can’t read anything and can’t open the Vault. It’s shown once; keep it in the Shortcut only.</p>
      {key ? (
        <div className="mt-2 rounded-xl border border-gold-500/40 bg-gold-500/5 p-3" data-shortcut-key="">
          <code className="block text-xs break-all select-all text-navy-900 dark:text-white">{key}</code>
          <div className="flex gap-2 mt-2"><CopyButton text={key} label="Copy key" /></div>
          <p className="text-xs text-amber-700 dark:text-amber-300 mt-2">Copy it now — you won’t be able to see it again (you can always make a new one).</p>
        </div>
      ) : info?.hasKey ? (
        <p className="text-sm mt-2 text-navy-700 dark:text-white/70">A key is active ({info.prefix}…){info.lastUsedAt ? ` · last used ${new Date(info.lastUsedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ' · not used yet'}.</p>
      ) : <p className="text-sm mt-2 text-navy-700 dark:text-white/70">No key yet.</p>}
      <div className="flex flex-wrap gap-2 mt-3">
        <button type="button" className="btn-white text-sm" onClick={make} disabled={busy} data-shortcut-make="">{busy ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />} {info?.hasKey ? 'Make a new key' : 'Make my capture key'}</button>
        {info?.hasKey && <button type="button" className="btn-ghost text-sm text-red-600 dark:text-red-400" onClick={remove} disabled={busy}><Trash2 size={14} /> Turn off</button>}
      </div>
      {error && <p className="text-sm text-red-600 dark:text-red-400 mt-2" role="alert">{error}</p>}

      <h3 className="text-sm font-semibold text-navy-900 dark:text-white mt-5">Build the Shortcut</h3>
      <ol className="text-sm text-navy-700 dark:text-white/70 mt-2 space-y-2.5 list-decimal pl-5" data-shortcut-steps="">
        <li>On your iPhone open the <strong>Shortcuts</strong> app → tap <strong>+</strong> → name it <strong>Add to Pocket</strong>.</li>
        <li>Add the action <strong>Dictate Text</strong> (Stop Listening: <em>After Pause</em>).</li>
        <li>Add <strong>Get Contents of URL</strong> and set:
          <ul className="mt-1 space-y-1 list-disc pl-5 text-[13px]">
            <li>URL: <code className="break-all">{url}</code> <CopyButton text={url} label="Copy URL" /></li>
            <li>Tap <em>Show More</em> → Method: <strong>POST</strong></li>
            <li>Headers → <strong>Add new header</strong>: name <code>X-Capture-Key</code>, value = <strong>your capture key</strong> (paste it)</li>
            <li>Request Body: <strong>JSON</strong> → <strong>Add new field</strong> → <em>Text</em>, name <code>text</code>, value = the <strong>Dictated Text</strong> variable</li>
          </ul>
        </li>
        <li>Optional: add <strong>Get Dictionary Value</strong> (key <code>message</code>) from <em>Contents of URL</em>, then <strong>Show Notification</strong> or <strong>Speak Text</strong>.</li>
        <li>Tap <strong>Done</strong>. Say <strong>“Hey Siri, Add to Pocket”</strong>, or add it to your Home Screen / Action Button / Back Tap.</li>
      </ol>
      <p className="text-xs text-navy-500 dark:text-white/50 mt-3">If Siri says it couldn’t add it, open Pocket Archive to check you’re signed in, or make a new key here. The key is never written to any log.</p>
    </section>
  );
}
