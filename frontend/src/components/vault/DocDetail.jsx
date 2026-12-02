import { useEffect, useRef, useState } from 'react';
import { X, Eye, EyeOff, Copy, Pencil, Share2, FileDown, Trash2, Maximize2, Bell, Users, WifiOff } from 'lucide-react';
import VaultImage from './VaultImage';
import ShowCard from './ShowCard';
import { typeOf, maskNumber } from '../../lib/vaultTypes';
import { reminderDays } from '../../lib/vaultReminders';
import { isNative } from '../../lib/platform';
import { Vault } from '../../native/vault';

const SHOW_MS = 20_000;
const fmt = iso => (iso ? new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '—');

function expiryBadge(iso) {
  if (!iso) return null;
  const days = Math.round((new Date(`${iso}T12:00:00`).getTime() - Date.now()) / 86400000);
  if (days < 0) return { text: 'Expired', cls: 'bg-red-500/15 text-red-700 dark:text-red-300' };
  if (days <= 60) return { text: `Expires in ${days} day${days === 1 ? '' : 's'}`, cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' };
  return { text: `Valid · ${Math.round(days / 30.4)} months left`, cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' };
}

/** One document: pictures, details (the number stays masked until "Show"), and what you can do with it */
export default function DocDetail({ doc, people, offline, onClose, onEdit, onShare, onExport, onDelete, notify }) {
  const [shown, setShown] = useState(false);
  const [card, setCard] = useState(false);
  const timer = useRef(0);
  const t = typeOf(doc.type);
  const owner = !doc.sharedWithMe;
  const person = owner ? people.find(p => p.id === doc.personId)?.name : doc.personName;
  const badge = t.hasExpiry ? expiryBadge(doc.expiresOn) : null;

  useEffect(() => () => clearTimeout(timer.current), []);
  const reveal = () => {
    clearTimeout(timer.current);
    if (shown) { setShown(false); return; }
    setShown(true);
    timer.current = setTimeout(() => setShown(false), SHOW_MS); // hides itself again
  };

  async function copy() {
    try {
      if (isNative) await Vault.copySensitive({ text: doc.number });
      else { await navigator.clipboard.writeText(doc.number); setTimeout(() => navigator.clipboard.writeText('').catch(() => {}), 30_000); }
      notify('Copied — the clipboard clears in 30 seconds');
    } catch { notify('Couldn’t copy'); }
  }

  const row = (label, value, extra) => (value ? (
    <div className="flex items-start gap-2 py-2 border-b border-navy-100 dark:border-white/10 last:border-0">
      <dt className="w-28 shrink-0 text-xs text-navy-500 dark:text-white/50 pt-0.5">{label}</dt>
      <dd className="flex-1 min-w-0 text-sm text-navy-900 dark:text-white break-words">{value}</dd>
      {extra}
    </div>
  ) : null);

  return (
    <div className="fixed inset-0 z-[60] bg-black/60 flex items-end sm:items-center justify-center" role="dialog" aria-label="Document" data-vault-doc="">
      <div className="w-full sm:max-w-lg max-h-[94vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-white dark:bg-navy-900 p-5">
        <div className="flex items-start gap-2 mb-3">
          <span className="text-2xl" aria-hidden="true">{t.icon}</span>
          <div className="flex-1 min-w-0">
            <h2 className="font-bold text-navy-900 dark:text-white truncate">{doc.title || t.label}</h2>
            <p className="text-xs text-navy-500 dark:text-white/50">{t.label}{doc.subtype ? ` · ${doc.subtype}` : ''}{person ? ` · ${person}` : ''}{doc.sharedWithMe ? ` · shared by ${doc.ownerName}` : ''}</p>
          </div>
          <button type="button" className="w-10 h-10 -mr-2 -mt-1 rounded-xl flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10" onClick={onClose} aria-label="Close"><X size={20} /></button>
        </div>

        {offline && <p className="text-xs flex items-center gap-1 text-amber-700 dark:text-amber-300 mb-2"><WifiOff size={12} /> Copy saved on this phone · read only</p>}

        {doc.files.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-2 snap-x">
            {doc.files.map(f => (
              <div key={f.id} className="snap-start shrink-0 w-[85%] sm:w-72">
                <VaultImage file={f} ownerId={doc.sharedWithMe ? doc.ownerId : undefined} offline={offline} className="w-full h-48 rounded-2xl" fit="contain" alt={f.side} />
                <p className="text-[11px] text-center text-navy-500 dark:text-white/50 mt-0.5 capitalize">{f.side === 'page' ? 'Page' : f.side}</p>
              </div>
            ))}
          </div>
        )}

        <dl className="mt-2">
          {row('Name', doc.holder)}
          {doc.number && row('Number', shown ? doc.number : maskNumber(doc.number), (
            <span className="flex items-center gap-1 shrink-0">
              <button type="button" className="btn-ghost text-xs min-h-[36px] px-2" onClick={reveal} aria-pressed={shown}>{shown ? <EyeOff size={13} /> : <Eye size={13} />} {shown ? 'Hide' : 'Show'}</button>
              <button type="button" className="btn-ghost text-xs min-h-[36px] px-2" onClick={copy}><Copy size={13} /> Copy</button>
            </span>
          ))}
          {row('Issued by', doc.issuer)}
          {row('Issued', doc.issuedOn && fmt(doc.issuedOn))}
          {t.hasExpiry && row('Expires', doc.expiresOn && fmt(doc.expiresOn), badge && <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${badge.cls}`}>{badge.text}</span>)}
          {row('Notes', doc.notes)}
        </dl>

        {owner && doc.expiresOn && (
          <p className="text-xs text-navy-500 dark:text-white/50 mt-2 flex items-center gap-1"><Bell size={12} /> {doc.reminders?.enabled === false ? 'Expiry reminders are off' : `Reminders ${reminderDays(doc).map(d => (d >= 60 ? `${Math.round(d / 30)} months` : `${d} days`)).join(' and ')} before it expires`}</p>
        )}
        {owner && (doc.sharedWith || []).length > 0 && <p className="text-xs text-navy-500 dark:text-white/50 mt-1 flex items-center gap-1"><Users size={12} /> Shared (read-only) with {doc.sharedWith.length} {doc.sharedWith.length === 1 ? 'person' : 'people'}</p>}

        <div className="flex flex-wrap gap-2 mt-4">
          {doc.files.length > 0 && <button type="button" className="btn-white text-sm" onClick={() => setCard(true)} data-show-card=""><Maximize2 size={14} /> Show card</button>}
          {owner && !offline && <button type="button" className="btn-white text-sm" onClick={() => onEdit(doc)}><Pencil size={14} /> Edit</button>}
          {owner && !offline && <button type="button" className="btn-white text-sm" onClick={() => onShare(doc)}><Share2 size={14} /> Share</button>}
          {owner && !offline && doc.files.length > 0 && <button type="button" className="btn-white text-sm" onClick={() => onExport(doc)}><FileDown size={14} /> Export PDF</button>}
          {owner && !offline && <button type="button" className="btn-ghost text-sm text-red-600 dark:text-red-400" onClick={() => onDelete(doc)}><Trash2 size={14} /> Delete</button>}
        </div>
      </div>
      {card && <ShowCard doc={doc} offline={offline} onClose={() => setCard(false)} />}
    </div>
  );
}
