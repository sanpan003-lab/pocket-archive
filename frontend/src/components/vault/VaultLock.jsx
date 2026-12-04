import { useState } from 'react';
import { Lock, Fingerprint, Loader2, ShieldCheck, WifiOff } from 'lucide-react';

/**
 * The locked Vault. Phone: fingerprint / PIN prompt (and a one-time "set up on this phone" with the account password).
 * Web: the account password again (+ the 2-step code when it's on).
 */
export default function VaultLock({ native, needsEnroll, twoFactor, busy, error, offlineCopy, passkey, faceWord = 'Face ID', onUnlockNative, onEnroll, onPassword, onPasskey }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [askCode, setAskCode] = useState(false);
  const needCode = askCode || twoFactor;

  async function submit(e, fn) {
    e.preventDefault();
    const r = await fn(password, needCode ? code : undefined);
    if (r?.twoFactorRequired) setAskCode(true);
    if (r?.ok) { setPassword(''); setCode(''); }
  }

  const field = 'search-input w-full';
  return (
    <div className="max-w-md mx-auto mt-6 sm:mt-12 glass-panel p-6 text-center" data-vault-state={needsEnroll ? 'enroll' : 'locked'}>
      <div className="w-16 h-16 mx-auto rounded-2xl bg-gold-500/10 flex items-center justify-center mb-3"><Lock size={30} className="text-gold-500" /></div>
      <h1 className="text-xl font-bold text-navy-900 dark:text-white">Vault</h1>
      <p className="text-sm text-navy-600 dark:text-white/60 mt-1 mb-4">
        {native
          ? (needsEnroll ? 'Set up the Vault on this phone: enter your account password once, then your fingerprint opens it.' : 'Passports, IDs and cards — opened with your fingerprint every time.')
          : (passkey ? `Use ${faceWord} to open the Vault, or your password. It locks again after 5 minutes.` : 'Enter your password to open the Vault. It locks again after 5 minutes.')}
      </p>

      {native && needsEnroll && (
        <form onSubmit={e => submit(e, onEnroll)} className="space-y-2 text-left">
          <input type="password" className={field} placeholder="Account password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} aria-label="Account password" />
          {needCode && <input inputMode="numeric" className={field} placeholder="2-step code" value={code} onChange={e => setCode(e.target.value)} aria-label="2-step code" />}
          <button type="submit" className="btn-white w-full justify-center" disabled={busy || !password}>{busy ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />} Set up fingerprint</button>
        </form>
      )}

      {native && !needsEnroll && (
        <button type="button" className="btn-white w-full justify-center py-3" disabled={busy} onClick={onUnlockNative} data-unlock="">
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Fingerprint size={18} />} Unlock with fingerprint
        </button>
      )}

      {!native && passkey && (
        <button type="button" className="btn-white w-full justify-center py-3 mb-3" disabled={busy} onClick={onPasskey} data-unlock-passkey="">
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Fingerprint size={18} />} Unlock with {faceWord}
        </button>
      )}
      {!native && (
        <form onSubmit={e => submit(e, onPassword)} className="space-y-2 text-left">
          <input type="password" className={field} placeholder="Password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} aria-label="Password" />
          {needCode && <input inputMode="numeric" className={field} placeholder="2-step code" value={code} onChange={e => setCode(e.target.value)} aria-label="2-step code" />}
          <button type="submit" className="btn-white w-full justify-center" disabled={busy || !password}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Lock size={15} />} Unlock</button>
        </form>
      )}

      {error && <p className="text-sm text-red-600 dark:text-red-400 mt-3" role="alert">{error}</p>}
      {native && offlineCopy && <p className="text-xs text-navy-500 dark:text-white/50 mt-3 flex items-center justify-center gap-1"><WifiOff size={12} /> No connection? The copy saved on this phone opens behind the same prompt.</p>}
    </div>
  );
}
