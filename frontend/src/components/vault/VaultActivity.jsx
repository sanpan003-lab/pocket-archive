import { useEffect, useState } from 'react';
import { vaultActivity } from '../../lib/api';

const LABEL = {
  opened: 'Opened the Vault', viewed: 'Viewed a document', added: 'Added a document', edited: 'Edited a document', deleted: 'Deleted a document',
  exported: 'Exported a PDF', shared: 'Shared a document', unshared: 'Stopped sharing a document', enrolled: 'Set up fingerprint on a phone',
  unlock_failed: 'A failed unlock attempt', reauth_export: 'Confirmed to export', opened_shared: 'Opened “Shared with me”',
  shared_with_me: 'A document was shared with you', viewed_shared: 'Viewed a shared document', viewed_by_other: 'Someone viewed a document you shared',
};
const when = iso => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Vault → Settings → Activity: what happened, on which device, when. Ids only — never document content. */
export default function VaultActivity({ fail }) {
  const [entries, setEntries] = useState(null);
  useEffect(() => { vaultActivity().then(r => setEntries(r.entries)).catch(err => { fail(err); setEntries([]); }); }, [fail]);
  if (!entries) return <div className="h-24 rounded-xl bg-navy-100 dark:bg-white/10 animate-pulse" />;
  if (!entries.length) return <p className="text-sm text-navy-500 dark:text-white/50">Nothing yet.</p>;
  return (
    <ul className="divide-y divide-navy-100 dark:divide-white/10" data-vault-activity="">
      {entries.map((e, i) => (
        <li key={i} className="py-2">
          <p className="text-sm text-navy-900 dark:text-white">{LABEL[e.action] || e.action}{e.byName ? ` — ${e.byName}` : ''}{e.withName ? ` — ${e.withName}` : ''}{e.fromName ? ` — ${e.fromName}` : ''}</p>
          <p className="text-xs text-navy-500 dark:text-white/50">{e.device} · {when(e.at)}</p>
        </li>
      ))}
    </ul>
  );
}
