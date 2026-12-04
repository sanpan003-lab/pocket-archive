import { useCallback, useEffect, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Lock, Plus, UserPlus, Settings as Cog, Share2, Users, WifiOff, X, Trash2, ShieldAlert } from 'lucide-react';
import VaultLock from '../components/vault/VaultLock';
import DocDetail from '../components/vault/DocDetail';
import DocEditor from '../components/vault/DocEditor';
import VaultShare from '../components/vault/VaultShare';
import VaultActivity from '../components/vault/VaultActivity';
import VaultKeyAlert from '../components/vault/VaultKeyAlert';
import QuickToast from '../components/quick/QuickToast';
import { typeOf, maskNumber } from '../lib/vaultTypes';
import { isNative } from '../lib/platform';
import { Vault } from '../native/vault';
import { vaultToken, setVaultToken, clearVaultToken } from '../lib/vaultSession';
import {
  vaultStatus, vaultUnlockPassword, vaultEnroll, vaultChallenge, vaultUnlockBiometric, vaultLockServer, vaultGet, vaultShared,
  vaultSavePeople, vaultDeleteDoc, vaultExportPdf, vaultFileBlob,
} from '../lib/api';
import { saveSnapshot, loadSnapshot, cacheFile, hasCachedFile, isOfflineError } from '../lib/vaultOffline';
import { syncVaultReminders } from '../lib/vaultRemindersNative';
import { blobToBase64 } from '../lib/vaultImage';
import { unlockVaultWithPasskey, passkeyError, faceIdWord } from '../lib/passkeys';

const AUTO_LOCK_MS = 60_000;
const EMPTY = { people: [], docs: [], shared: [] };
const noNetwork = isOfflineError;
const apiError = err => err?.response?.data?.error || err?.message || 'Something went wrong';

/** Vault: passports, IDs, insurance cards. Opens behind a fingerprint (phone) or your password (web), every time. */
export default function VaultPage() {
  const [phase, setPhase] = useState('locked'); // locked | busy | open
  const [offline, setOffline] = useState(false);
  const [needsEnroll, setNeedsEnroll] = useState(false);
  const [twoFactor, setTwoFactor] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState(EMPTY);
  const [tab, setTab] = useState(null);       // person id | 'shared' | 'settings'
  const [detail, setDetail] = useState(null);
  const [editing, setEditing] = useState(null); // {} = new
  const [sharing, setSharing] = useState(null);
  const [toast, setToast] = useState(null);
  const [askPassword, setAskPassword] = useState(null); // web: re-enter the password for an export
  const [hasPasskey, setHasPasskey] = useState(false);   // web: this account has a passkey on this device (Face ID)
  const [hasOfflineCopy, setHasOfflineCopy] = useState(false);
  const alive = useRef(true);

  const say = useCallback((text, tone = 'success', icon = '🔒') => setToast({ id: Date.now(), icon, text, tone }), []);

  // ── lock ──────────────────────────────────────────────────────────────
  const lock = useCallback((message) => {
    if (vaultToken()) vaultLockServer().catch(() => {});
    clearVaultToken();
    if (!alive.current) return;
    setData(EMPTY); setDetail(null); setEditing(null); setSharing(null); setAskPassword(null); setOffline(false);
    setPhase('locked');
    if (message) setError(message);
  }, []);

  const fail = useCallback(err => {
    if (err?.response?.status === 423) { lock('The Vault locked. Unlock it again.'); return; }
    say(apiError(err), 'review', '⚠️');
  }, [lock, say]);

  useEffect(() => {
    alive.current = true;
    if (isNative) Vault.setSecure({ on: true }).catch(() => {}); // no screenshots, no Recents thumbnail
    return () => {
      alive.current = false;
      if (vaultToken()) vaultLockServer().catch(() => {}); // leaving the screen locks it
      clearVaultToken();
      if (isNative) { Vault.setSecure({ on: false }).catch(() => {}); Vault.showCard({ on: false }).catch(() => {}); }
    };
  }, []);

  // 60 s in the background (or the tab hidden) locks it
  useEffect(() => {
    let hiddenAt = 0;
    let timer = 0;
    const away = () => { if (hiddenAt) return; hiddenAt = Date.now(); clearTimeout(timer); timer = setTimeout(() => lock('Locked after a minute away.'), AUTO_LOCK_MS); };
    const back = () => { clearTimeout(timer); if (hiddenAt && Date.now() - hiddenAt >= AUTO_LOCK_MS) lock('Locked after a minute away.'); hiddenAt = 0; };
    const onVis = () => (document.visibilityState === 'hidden' ? away() : back());
    document.addEventListener('visibilitychange', onVis);
    const sub = isNative ? CapApp.addListener('appStateChange', s => (s.isActive ? back() : away())) : null;
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', onVis); sub?.then(h => h.remove()); };
  }, [lock]);

  // ── data ──────────────────────────────────────────────────────────────
  const load = useCallback(async () => {
    const [mine, shared] = await Promise.all([vaultGet(), vaultShared().catch(() => ({ docs: [] }))]);
    if (!alive.current) return;
    const next = { people: mine.people, docs: mine.docs, shared: shared.docs };
    setData(next);
    // an open document shows its fresh state (sharing changed, edited elsewhere…) or closes if it is gone
    setDetail(d => (d ? [...next.docs, ...next.shared].find(x => x.id === d.id) || null : d));
    setTab(t => (t && (t === 'shared' || t === 'settings' || mine.people.some(p => p.id === t)) ? t : mine.people[0]?.id));
    if (isNative) {
      saveSnapshot(next).catch(() => {});
      syncVaultReminders(next.docs, next.people);
      // keep the pictures on this phone (encrypted database) so it opens offline
      (async () => {
        for (const d of [...next.docs, ...next.shared]) {
          for (const f of d.files) {
            try {
              if (await hasCachedFile(f.id)) continue;
              await cacheFile(f.id, await vaultFileBlob(f.id, d.sharedWithMe ? d.ownerId : undefined));
            } catch { /* next time */ }
          }
        }
      })();
    }
  }, []);

  useEffect(() => {
    const onLive = e => { if (e.detail?.type === 'vault' && phase === 'open' && !offline && vaultToken()) load().catch(() => {}); };
    window.addEventListener('pa:live', onLive);
    return () => window.removeEventListener('pa:live', onLive);
  }, [phase, offline, load]);

  const opened = useCallback(async t => {
    setVaultToken(t.token, t.expiresAt);
    setError('');
    await load();
    if (alive.current) { setOffline(false); setPhase('open'); }
  }, [load]);

  // ── unlock ────────────────────────────────────────────────────────────
  const openOfflineCopy = useCallback(async () => {
    const snap = await loadSnapshot();
    if (!snap) { setError('No connection, and nothing saved on this phone yet. Open the Vault once while online.'); setPhase('locked'); return; }
    await Vault.authenticate({ title: 'Open the Vault (offline copy)' }); // the same prompt, no server
    setData({ people: snap.people || [], docs: snap.docs || [], shared: snap.shared || [] });
    setTab(snap.people?.[0]?.id || null);
    setOffline(true);
    setPhase('open');
  }, []);

  const unlockNative = useCallback(async () => {
    setError(''); setPhase('busy');
    try {
      let st;
      try { st = await vaultStatus(); } catch (err) { if (noNetwork(err)) { await openOfflineCopy(); return; } throw err; }
      setTwoFactor(!!st.twoFactor);
      const caps = await Vault.capabilities();
      if (!st.enrolled || !caps.keyExists) { setNeedsEnroll(true); setPhase('locked'); return; }
      const { nonce } = await vaultChallenge();
      const { signature } = await Vault.signChallenge({ nonce, title: 'Open the Vault' });
      await opened(await vaultUnlockBiometric(nonce, signature));
    } catch (err) {
      setPhase('locked');
      if (err?.code === 'CANCELLED') return;
      if (err?.code === 'KEY_INVALIDATED' || err?.code === 'NO_KEY') { setNeedsEnroll(true); setError('Your fingerprints changed: set up the Vault on this phone again.'); return; }
      if (err?.response?.data?.needsEnroll) { setNeedsEnroll(true); return; }
      setError(apiError(err));
    }
  }, [opened, openOfflineCopy]);

  const enroll = useCallback(async (password, code) => {
    setError(''); setPhase('busy');
    try {
      const { publicKey } = await Vault.enrollKey();
      const r = await vaultEnroll({ password, code, publicKey, label: 'This phone' });
      if (r.twoFactorRequired) { setPhase('locked'); setTwoFactor(true); return { twoFactorRequired: true }; }
      setNeedsEnroll(false);
      await unlockNative();
      return { ok: true };
    } catch (err) { setPhase('locked'); setError(apiError(err)); return null; }
  }, [unlockNative]);

  // Web: Face ID / Touch ID / Windows Hello (a passkey with user verification) → the same unlock token
  const unlockPasskey = useCallback(async () => {
    setError(''); setPhase('busy');
    try { await opened(await unlockVaultWithPasskey('open')); }
    catch (err) {
      setPhase('locked');
      const msg = passkeyError(err, '');
      if (msg === null) return; // cancelled
      setError(msg || apiError(err) || 'Face ID didn’t work — use your password');
    }
  }, [opened]);

  const unlockPassword = useCallback(async (password, code) => {
    setError(''); setPhase('busy');
    try {
      const r = await vaultUnlockPassword(password, code);
      if (r.twoFactorRequired) { setPhase('locked'); setTwoFactor(true); return { twoFactorRequired: true }; }
      await opened(r);
      return { ok: true };
    } catch (err) {
      setPhase('locked');
      if (err?.response?.data?.twoFactorRequired) { setTwoFactor(true); }
      setError(apiError(err));
      return null;
    }
  }, [opened]);

  // Every time the Vault opens: the prompt (phone) — and a peek at whether there is an offline copy
  useEffect(() => {
    if (isNative) {
      loadSnapshot().then(s => setHasOfflineCopy(!!s)).catch(() => {});
      const t = setTimeout(unlockNative, 0); // the prompt, every time the Vault opens
      return () => clearTimeout(t);
    }
    vaultStatus().then(s => { setTwoFactor(!!s.twoFactor); setHasPasskey(!!s.passkey); }).catch(() => {});
    return undefined;
  }, [unlockNative]);

  // ── actions ───────────────────────────────────────────────────────────
  const refreshAfter = async (message) => { await load(); if (message) say(message); };

  async function addPerson() {
    const name = window.prompt('Whose documents? (a name)');
    if (!name?.trim()) return;
    try {
      await vaultSavePeople([...data.people, { name: name.trim() }]);
      await load();
    } catch (err) { fail(err); }
  }

  async function removePerson(p) {
    if (data.docs.some(d => d.personId === p.id)) { say('Move or delete their documents first', 'review', '⚠️'); return; }
    if (!window.confirm(`Remove “${p.name}”?`)) return;
    try { await vaultSavePeople(data.people.filter(x => x.id !== p.id)); await load(); } catch (err) { fail(err); }
  }

  async function removeDoc(doc) {
    if (!window.confirm(`Delete “${doc.title}” from the Vault? This can’t be undone.`)) return;
    try { await vaultDeleteDoc(doc.id); setDetail(null); await refreshAfter('Deleted'); } catch (err) { fail(err); }
  }

  async function exportDoc(doc) {
    if (!window.confirm('Export this document as a PDF?\n\nThe PDF is NOT encrypted: anyone who gets the file can read it. Delete it when you are done.')) return;
    try {
      let proof;
      if (isNative) {
        const { nonce } = await vaultChallenge();
        const { signature } = await Vault.signChallenge({ nonce, title: 'Export this document' }); // a fresh prompt
        proof = await vaultUnlockBiometric(nonce, signature, 'export');
      } else {
        if (hasPasskey) {
          try { proof = await unlockVaultWithPasskey('export'); } // a fresh Face ID check
          catch (err) { if (passkeyError(err, '') === null) return; /* cancelled */ }
        }
        if (!proof) proof = await new Promise((resolve, reject) => setAskPassword({ resolve, reject }));
      }
      const pdf = await vaultExportPdf(doc.id, proof.token);
      const name = `${(doc.title || 'document').replace(/[^A-Za-z0-9 -]/g, '').slice(0, 40) || 'document'}.pdf`;
      if (isNative) await Vault.shareFile({ base64: await blobToBase64(pdf), name, mime: 'application/pdf' });
      else { const url = URL.createObjectURL(pdf); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000); }
      say('Exported — the file is not encrypted', 'queued', '📄');
    } catch (err) { if (err?.code === 'CANCELLED' || err === 'cancelled') return; fail(err); }
  }

  // ── render ────────────────────────────────────────────────────────────
  const person = data.people.find(p => p.id === tab);
  const docs = tab === 'shared' ? data.shared : data.docs.filter(d => d.personId === tab);

  return (
    <div className="max-w-3xl mx-auto pb-24" data-vault-page="" data-vault-phase={phase}>
      <QuickToast toast={toast} onDismiss={() => setToast(null)} />
      <VaultKeyAlert />

      {phase !== 'open' ? (
        <VaultLock native={isNative} needsEnroll={needsEnroll} twoFactor={twoFactor} busy={phase === 'busy'} error={error} offlineCopy={hasOfflineCopy}
          passkey={hasPasskey} faceWord={faceIdWord()}
          onUnlockNative={unlockNative} onEnroll={enroll} onPassword={unlockPassword} onPasskey={unlockPasskey} />
      ) : (
        <>
          <div className="flex items-center gap-2 mb-3">
            <Lock size={20} className="text-gold-500" />
            <h1 className="flex-1 text-xl font-bold text-navy-900 dark:text-white">Vault</h1>
            <button type="button" className="btn-ghost text-sm" onClick={() => lock()} data-lock="">Lock</button>
          </div>
          {offline && <p className="text-xs flex items-center gap-1.5 rounded-xl bg-amber-500/10 text-amber-800 dark:text-amber-200 px-3 py-2 mb-3" role="status"><WifiOff size={13} /> Offline copy from this phone · read only</p>}

          <div className="flex gap-1.5 overflow-x-auto pb-2 -mx-1 px-1" role="tablist" aria-label="People">
            {data.people.map(p => (
              <button key={p.id} type="button" role="tab" aria-selected={tab === p.id} onClick={() => setTab(p.id)}
                className={`shrink-0 px-3.5 py-2 rounded-xl text-sm font-semibold min-h-[40px] ${tab === p.id ? 'bg-gold-500 text-white' : 'bg-navy-50 dark:bg-white/10 text-navy-700 dark:text-white/75'}`}>{p.name}</button>
            ))}
            {!offline && <button type="button" className="shrink-0 px-3 py-2 rounded-xl text-sm min-h-[40px] border border-dashed border-navy-300 dark:border-white/25 text-navy-600 dark:text-white/70 flex items-center gap-1" onClick={addPerson}><UserPlus size={14} /> Add person</button>}
            <button type="button" role="tab" aria-selected={tab === 'shared'} onClick={() => setTab('shared')} className={`shrink-0 px-3.5 py-2 rounded-xl text-sm font-semibold min-h-[40px] flex items-center gap-1 ${tab === 'shared' ? 'bg-gold-500 text-white' : 'bg-navy-50 dark:bg-white/10 text-navy-700 dark:text-white/75'}`}><Users size={14} /> Shared with me{data.shared.length ? ` · ${data.shared.length}` : ''}</button>
            <button type="button" role="tab" aria-selected={tab === 'settings'} onClick={() => setTab('settings')} className={`shrink-0 px-3 py-2 rounded-xl min-h-[40px] ${tab === 'settings' ? 'bg-gold-500 text-white' : 'bg-navy-50 dark:bg-white/10 text-navy-700 dark:text-white/75'}`} aria-label="Vault settings"><Cog size={16} /></button>
          </div>

          {tab === 'settings' ? (
            <div className="glass-panel p-5 mt-2 space-y-4">
              <div>
                <h2 className="font-bold text-navy-900 dark:text-white mb-1">Security</h2>
                <ul className="text-sm text-navy-600 dark:text-white/65 space-y-1 list-disc pl-5">
                  <li>Everything is encrypted on the server (AES-256-GCM) and never goes to any AI.</li>
                  <li>{isNative ? 'Your fingerprint (or phone PIN) is asked every time the Vault opens.' : 'Your password is asked every time the Vault opens on the web.'}</li>
                  <li>It locks when you leave this screen, after a minute in the background, and after 5 minutes open.</li>
                  <li>Screenshots and the app switcher preview are blocked on these screens{isNative ? '' : ' (phone app)'}.</li>
                </ul>
              </div>
              {data.people.length > 0 && !offline && (
                <div>
                  <h2 className="font-bold text-navy-900 dark:text-white mb-1">People</h2>
                  <ul className="divide-y divide-navy-100 dark:divide-white/10">
                    {data.people.map(p => (
                      <li key={p.id} className="flex items-center gap-2 py-1.5 text-sm text-navy-900 dark:text-white"><span className="flex-1">{p.name}</span><button type="button" className="btn-ghost text-xs text-red-600 dark:text-red-400" onClick={() => removePerson(p)}><Trash2 size={12} /> Remove</button></li>
                    ))}
                  </ul>
                </div>
              )}
              {!offline && <div><h2 className="font-bold text-navy-900 dark:text-white mb-1">Activity</h2><VaultActivity fail={fail} /></div>}
            </div>
          ) : (
            <>
              {docs.length === 0 ? (
                <div className="glass-panel p-8 text-center mt-2">
                  <p className="text-navy-600 dark:text-white/60 text-sm">{tab === 'shared' ? 'Nothing shared with you yet.' : `No documents for ${person?.name || 'this person'} yet.`}</p>
                </div>
              ) : (
                <ul className="grid gap-2 mt-2 sm:grid-cols-2">
                  {docs.map(d => {
                    const t = typeOf(d.type);
                    return (
                      <li key={d.id}>
                        <button type="button" onClick={() => setDetail(d)} className="w-full text-left glass-panel p-3.5 flex items-center gap-3 min-h-[68px]" data-vault-doc-card="">
                          <span className="text-2xl" aria-hidden="true">{t.icon}</span>
                          <span className="flex-1 min-w-0">
                            <span className="block font-semibold text-navy-900 dark:text-white truncate">{d.title || t.label}</span>
                            <span className="block text-xs text-navy-500 dark:text-white/50 truncate">{[t.label, d.number && maskNumber(d.number), d.expiresOn && `exp ${d.expiresOn}`].filter(Boolean).join(' · ')}</span>
                          </span>
                          {(d.sharedWith || []).length > 0 && <Share2 size={14} className="text-navy-400 shrink-0" aria-label="Shared" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {tab !== 'shared' && !offline && (
                <button type="button" onClick={() => setEditing({})} className="fixed right-4 bottom-20 sm:bottom-6 z-30 h-14 px-5 rounded-2xl bg-gold-500 text-white font-semibold shadow-xl flex items-center gap-2" data-add-doc=""><Plus size={20} /> Add document</button>
              )}
            </>
          )}
        </>
      )}

      {detail && (
        <DocDetail doc={detail} people={data.people} offline={offline} notify={t => say(t)}
          onClose={() => setDetail(null)} onEdit={d => { setDetail(null); setEditing(d); }} onShare={d => setSharing(d)} onExport={exportDoc} onDelete={removeDoc} />
      )}
      {editing && (
        <DocEditor doc={editing.id ? editing : null} people={data.people} defaultPersonId={tab !== 'shared' && tab !== 'settings' ? tab : undefined}
          onClose={() => setEditing(null)} fail={fail}
          onSaved={() => { setEditing(null); refreshAfter('Saved'); }} />
      )}
      {sharing && <VaultShare doc={data.docs.find(d => d.id === sharing.id) || sharing} onClose={() => setSharing(null)} onChanged={() => load().catch(() => {})} fail={fail} />}
      {askPassword && <PasswordPrompt twoFactor={twoFactor} onCancel={() => { askPassword.reject('cancelled'); setAskPassword(null); }}
        onSubmit={async (pw, code) => { const r = await vaultUnlockPassword(pw, code, 'export'); if (r.twoFactorRequired) return { twoFactorRequired: true }; askPassword.resolve(r); setAskPassword(null); return { ok: true }; }} />}
    </div>
  );
}

/** Web: the password again before an export (a fresh proof, single use) */
function PasswordPrompt({ onSubmit, onCancel, twoFactor }) {
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [needCode, setNeedCode] = useState(twoFactor);
  const [err, setErr] = useState('');
  async function go(e) {
    e.preventDefault();
    try { const r = await onSubmit(pw, needCode ? code : undefined); if (r?.twoFactorRequired) setNeedCode(true); } catch (ex) { setErr(apiError(ex)); }
  }
  return (
    <div className="fixed inset-0 z-[80] bg-black/60 flex items-center justify-center p-4" role="dialog" aria-label="Confirm with your password">
      <form onSubmit={go} className="w-full max-w-sm rounded-3xl bg-white dark:bg-navy-900 p-5 space-y-2">
        <div className="flex items-center gap-2"><ShieldAlert size={18} className="text-gold-500" /><h2 className="flex-1 font-bold text-navy-900 dark:text-white">Confirm to export</h2><button type="button" onClick={onCancel} aria-label="Cancel"><X size={18} /></button></div>
        <input type="password" className="search-input w-full" placeholder="Password" value={pw} onChange={e => setPw(e.target.value)} autoComplete="current-password" aria-label="Password" />
        {needCode && <input className="search-input w-full" placeholder="2-step code" inputMode="numeric" value={code} onChange={e => setCode(e.target.value)} aria-label="2-step code" />}
        {err && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{err}</p>}
        <button type="submit" className="btn-white w-full justify-center" disabled={!pw}>Export</button>
      </form>
    </div>
  );
}
