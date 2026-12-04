import { useEffect, useState } from 'react';
import { ScanFace, Loader2, X } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { isIos, platformAuthenticatorAvailable, addPasskey, defaultPasskeyName, passkeyError } from '../../lib/passkeys';
import { getPasskeys } from '../../lib/api';

import { rememberFaceId, hasFaceId, snoozedUntil, snoozeFaceId } from '../../lib/iosPrefs';

const SNOOZE_MS = 30 * 86400_000;

/**
 * iPhone / iPad, after signing in with the password: offer "Use Face ID next time" once (a passkey with user
 * verification). Sign-in, the Vault and the app lock then use Face ID; the password stays as the fallback.
 */
export default function FaceIdOffer() {
  const { user } = useApp();
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!user || !isIos() || hasFaceId()) return undefined;
    if (snoozedUntil() > Date.now()) return undefined;
    let alive = true;
    (async () => {
      if (!(await platformAuthenticatorAvailable())) return;
      // another device's passkey doesn't count: this one asks once
      try { await getPasskeys(); } catch { return; }
      if (alive) setTimeout(() => alive && setShow(true), 2500); // after the welcome tour had its moment
    })();
    return () => { alive = false; };
  }, [user]);

  if (!show || user?.welcomePending) return null;

  async function enable() {
    setBusy(true); setError('');
    try { await addPasskey(defaultPasskeyName()); rememberFaceId(); setDone(true); setTimeout(() => setShow(false), 2500); }
    catch (err) { const m = passkeyError(err, 'Couldn’t set up Face ID — you can try again in Settings → iPhone.'); if (m) setError(m); }
    finally { setBusy(false); }
  }
  function later() { snoozeFaceId(SNOOZE_MS); setShow(false); }

  return (
    <div className="fixed inset-x-0 bottom-0 z-[250] p-3 pb-[calc(env(safe-area-inset-bottom,0px)+12px)] sm:max-w-md sm:mx-auto" role="dialog" aria-label="Use Face ID next time" data-faceid-offer="">
      <div className="glass-panel p-4 shadow-2xl">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 shrink-0 rounded-xl bg-gold-500/10 flex items-center justify-center"><ScanFace size={22} className="text-gold-500" /></div>
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-navy-900 dark:text-white">{done ? 'Face ID is on' : 'Use Face ID next time?'}</p>
            <p className="text-sm text-navy-600 dark:text-white/60 mt-0.5">{done ? 'Sign in, the Vault and the app lock can use Face ID now. Your password still works.' : 'Sign in and open the Vault with a look instead of typing your password. Your password stays as the backup.'}</p>
            {error && <p className="text-sm text-red-600 dark:text-red-400 mt-1" role="alert">{error}</p>}
            {!done && (
              <div className="flex gap-2 mt-3">
                <button type="button" className="btn-white text-sm" onClick={enable} disabled={busy} data-faceid-enable="">{busy ? <Loader2 size={14} className="animate-spin" /> : <ScanFace size={14} />} Use Face ID</button>
                <button type="button" className="btn-ghost text-sm" onClick={later}>Not now</button>
              </div>
            )}
          </div>
          {!done && <button type="button" className="p-2 -m-1 text-navy-400" aria-label="Close" onClick={later}><X size={16} /></button>}
        </div>
      </div>
    </div>
  );
}
