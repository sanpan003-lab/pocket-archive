import { useCallback, useEffect, useRef, useState } from 'react';
import { ScanFace, Loader2, Lock, LogOut } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { webLockOn } from '../../lib/iosPrefs';
import { passkeysSupported, verifyAppLockWithPasskey, passkeyError, faceIdWord } from '../../lib/passkeys';

// Web app lock (2.15.0): the home-screen app asks Face ID / Touch ID when it is opened again, if you turned it on
// (Settings → iPhone). Per device (localStorage). Verified by the server (a passkey with user verification), and
// iOS needs a tap to show Face ID, so the lock screen has a button. "Sign out" is the password fallback.
const AWAY_MS = 20_000; // away from the app for longer than this → locked again

export default function WebAppLock() {
  const { logout } = useApp();
  const [enabled, setEnabled] = useState(webLockOn());
  const [locked, setLocked] = useState(webLockOn()); // a cold open is locked too
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const hiddenAt = useRef(0);

  useEffect(() => {
    const sync = () => setEnabled(webLockOn());
    window.addEventListener('pa:weblock', sync);
    return () => window.removeEventListener('pa:weblock', sync);
  }, []);
  useEffect(() => {
    if (!enabled) return undefined;
    const onVis = () => {
      if (document.visibilityState === 'hidden') hiddenAt.current = Date.now();
      else if (hiddenAt.current && Date.now() - hiddenAt.current > AWAY_MS) setLocked(true);
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [enabled]);

  const unlock = useCallback(async () => {
    setBusy(true); setError('');
    try { if (await verifyAppLockWithPasskey()) setLocked(false); }
    catch (err) {
      const m = passkeyError(err, '');
      if (m === null) return;
      setError(!err?.response ? 'No connection — connect to unlock.' : (m || 'Face ID didn’t work'));
    } finally { setBusy(false); }
  }, []);

  if (!passkeysSupported() || !enabled || !locked) return null;
  return (
    <div className="fixed inset-0 z-[9999] flex flex-col items-center justify-center text-center px-6 bg-[#0F172A] text-white" role="dialog" aria-label="Locked" data-web-lock="">
      <div className="w-16 h-16 rounded-2xl bg-white/10 flex items-center justify-center mb-4"><Lock size={30} /></div>
      <h1 className="text-xl font-bold">Pocket Archive is locked</h1>
      <p className="text-white/60 text-sm mt-1 mb-5">Use {faceIdWord()} to open it.</p>
      <button type="button" className="btn-white justify-center px-6 py-3" onClick={unlock} disabled={busy} data-weblock-unlock="">
        {busy ? <Loader2 size={16} className="animate-spin" /> : <ScanFace size={18} />} Unlock
      </button>
      {error && <p className="text-sm text-red-300 mt-3" role="alert">{error}</p>}
      <button type="button" className="mt-8 text-sm text-white/60 flex items-center gap-1.5" onClick={() => { setLocked(false); logout(); }}><LogOut size={14} /> Use my password instead (sign out)</button>
    </div>
  );
}
