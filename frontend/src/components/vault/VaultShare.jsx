import { useEffect, useState } from 'react';
import { X, UserPlus, UserMinus, Loader2 } from 'lucide-react';
import { getSharePeople, vaultShare, vaultUnshare } from '../../lib/api';

/** Share one document, read-only, with another account; revoke any time. They open it under "Shared with me" in their Vault. */
export default function VaultShare({ doc, onClose, onChanged, fail }) {
  const [people, setPeople] = useState(null);
  const [shared, setShared] = useState(() => new Set((doc.sharedWith || []).map(s => s.userId)));
  const [busy, setBusy] = useState(null);

  useEffect(() => { getSharePeople().then(setPeople).catch(() => setPeople([])); }, []);

  async function toggle(p) {
    setBusy(p.id);
    try {
      if (shared.has(p.id)) await vaultUnshare(doc.id, p.id); else await vaultShare(doc.id, p.id);
      setShared(s => { const n = new Set(s); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; });
      onChanged();
    } catch (err) { fail(err); } finally { setBusy(null); }
  }

  return (
    <div className="fixed inset-0 z-[65] bg-black/60 flex items-end sm:items-center justify-center" role="dialog" aria-label="Share document">
      <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-navy-900 p-5">
        <div className="flex items-center gap-2 mb-1">
          <h2 className="flex-1 font-bold text-navy-900 dark:text-white">Share “{doc.title}”</h2>
          <button type="button" className="w-10 h-10 rounded-xl flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10" onClick={onClose} aria-label="Close"><X size={20} /></button>
        </div>
        <p className="text-xs text-navy-500 dark:text-white/50 mb-3">They can look at it (read-only), only after they open their own Vault. Remove them any time. Every view is in your activity log.</p>
        {!people ? <div className="h-12 rounded-xl bg-navy-100 dark:bg-white/10 animate-pulse" /> : people.length === 0 ? <p className="text-sm text-navy-500">No other accounts yet.</p> : (
          <ul className="divide-y divide-navy-100 dark:divide-white/10">
            {people.map(p => (
              <li key={p.id} className="flex items-center gap-3 py-2.5">
                <span className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold text-white" style={{ background: p.color || '#64748B' }}>{p.initials}</span>
                <span className="flex-1 text-sm font-medium text-navy-900 dark:text-white">{p.name}</span>
                <button type="button" className={shared.has(p.id) ? 'btn-ghost text-sm text-red-600 dark:text-red-400' : 'btn-white text-sm'} disabled={busy === p.id} onClick={() => toggle(p)}>
                  {busy === p.id ? <Loader2 size={14} className="animate-spin" /> : shared.has(p.id) ? <UserMinus size={14} /> : <UserPlus size={14} />} {shared.has(p.id) ? 'Remove' : 'Share'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
