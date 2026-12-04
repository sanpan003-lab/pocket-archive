import { useEffect, useRef, useState } from 'react';
import { X, ScanLine, ImagePlus, Loader2, Sparkles, Save } from 'lucide-react';
import VaultImage from './VaultImage';
import { TYPES, typeOf, defaultTitle } from '../../lib/vaultTypes';
import { vaultUploadFile, vaultCreateDoc, vaultUpdateDoc } from '../../lib/api';
import { pickFiles } from '../../lib/attachments';
import { downscaleImage, base64ToBlob, blobToBase64 } from '../../lib/vaultImage';
import { parseOcr } from '../../lib/vaultOcr';
import { isNative } from '../../lib/platform';
import { scanWeb } from '../../lib/scan/scanBus';
import { Vault } from '../../native/vault';
import { QuickRecorder } from '../../native/quickRecorder';

const inputCls = 'search-input w-full';
const Field = ({ label, children, suggested }) => (
  <label className="block">
    <span className="flex items-center gap-1 text-xs font-semibold text-navy-600 dark:text-white/65 mb-1">{label}{suggested && <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-gold-600 dark:text-gold-400"><Sparkles size={10} /> suggested — check it</span>}</span>
    {children}
  </label>
);

/** Add or edit a document. Pictures stay in memory until you save; suggestions from on-device text recognition need your OK. */
export default function DocEditor({ doc, people, defaultPersonId, onClose, onSaved, fail }) {
  const [type, setType] = useState(doc?.type || 'passport');
  const [personId, setPersonId] = useState(doc?.personId || defaultPersonId || people[0]?.id);
  const [subtype, setSubtype] = useState(doc?.subtype || '');
  const [title, setTitle] = useState(doc?.title || '');
  const [titleTouched, setTitleTouched] = useState(!!doc?.title);
  const [holder, setHolder] = useState(doc?.holder || '');
  const [number, setNumber] = useState(doc?.number || '');
  const [issuer, setIssuer] = useState(doc?.issuer || '');
  const [issuedOn, setIssuedOn] = useState(doc?.issuedOn || '');
  const [expiresOn, setExpiresOn] = useState(doc?.expiresOn || '');
  const [notes, setNotes] = useState(doc?.notes || '');
  const [remind, setRemind] = useState(doc?.reminders?.enabled !== false);
  const [days, setDays] = useState((doc?.reminders?.days || typeOf(doc?.type || 'passport').days).join(', '));
  const [slots, setSlots] = useState(() => {
    const byside = side => doc?.files?.find(f => f.side === side || (side === 'front' && f.side === 'page'));
    return { front: byside('front') || null, back: byside('back') || null };
  });
  const [suggested, setSuggested] = useState({});
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const blobUrls = useRef([]);

  const t = typeOf(type);
  const personName = people.find(p => p.id === personId)?.name || '';
  const effectiveTitle = titleTouched ? title : defaultTitle(type, personName, subtype);

  useEffect(() => () => blobUrls.current.forEach(u => URL.revokeObjectURL(u)), []);

  /** A new picture for a side: {blob, url, mime} (not uploaded until Save) */
  function setSide(side, blob) {
    const url = URL.createObjectURL(blob);
    blobUrls.current.push(url);
    setSlots(s => ({ ...s, [side]: { blob, url, mime: blob.type || 'image/jpeg', size: blob.size, side } }));
    if (side === 'front') suggest(blob);
  }

  async function suggest(blob) {
    if (!isNative || !/^image\//.test(blob.type)) return; // on-device only: no recognition on the web
    setReading(true);
    try {
      const r = await Vault.ocr({ image: await blobToBase64(blob) });
      const s = parseOcr(r.text);
      const marks = {};
      if (s.holder && !holder) { setHolder(s.holder); marks.holder = true; }
      if (s.number && !number) { setNumber(s.number); marks.number = true; }
      if (s.issuedOn && !issuedOn) { setIssuedOn(s.issuedOn); marks.issuedOn = true; }
      if (s.expiresOn && !expiresOn && t.hasExpiry) { setExpiresOn(s.expiresOn); marks.expiresOn = true; }
      setSuggested(marks);
    } catch { /* recognition is a convenience */ } finally { setReading(false); }
  }

  async function scan(side) {
    try {
      if (!isNative) { // web / iPhone Home Screen app: the in-page scanner; the picture is only held in memory until it is saved in the Vault
        const res = await scanWeb({ mode: 'single', pageLimit: 1, vault: true, title: side === 'back' ? 'Scan the back' : 'Scan the front' });
        if (res?.pages?.[0]) setSide(side, res.pages[0]);
        return;
      }
      const r = await QuickRecorder.scanPages({ pageLimit: 1 });
      const page = r.pages?.[0];
      if (page) setSide(side, base64ToBlob(page.base64, page.mime));
    } catch (err) { if (!/cancel/i.test(err?.message || '') && err?.code !== 'CANCELLED') fail(err); }
  }

  async function choose(side) {
    const [file] = await pickFiles({ accept: 'image/jpeg,image/png,image/webp,application/pdf', multiple: false });
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) { fail(new Error('That file is over 15 MB')); return; }
    setSide(side, await downscaleImage(file));
  }

  async function save() {
    setSaving(true);
    try {
      const files = [];
      for (const side of ['front', 'back']) {
        const s = slots[side];
        if (!s) continue;
        if (s.id) files.push({ id: s.id, side, mime: s.mime, size: s.size });
        else if (s.blob) { const up = await vaultUploadFile(s.blob); files.push({ id: up.id, side, mime: up.mime, size: up.size }); }
      }
      const body = {
        personId, type, subtype: type === 'insurance_card' ? subtype : '', title: effectiveTitle, holder, number, issuer,
        issuedOn: issuedOn || null, expiresOn: t.hasExpiry ? (expiresOn || null) : null, notes, files,
        reminders: { enabled: remind, days: days.split(/[ ,]+/).map(Number).filter(n => n >= 1 && n <= 1100) },
      };
      onSaved(doc ? await vaultUpdateDoc(doc.id, body) : await vaultCreateDoc(body));
    } catch (err) { fail(err); setSaving(false); }
  }

  const slotUi = (side, label) => {
    const s = slots[side];
    return (
      <div key={side} className="flex-1 min-w-0">
        <p className="text-xs font-semibold text-navy-600 dark:text-white/65 mb-1">{label}</p>
        <div className="h-28 rounded-2xl border border-dashed border-navy-200 dark:border-white/20 overflow-hidden flex items-center justify-center bg-navy-50/50 dark:bg-white/5">
          {s?.url ? (s.mime === 'application/pdf' ? <span className="text-xs">PDF</span> : <img src={s.url} alt={label} className="w-full h-full object-contain" />)
            : s?.id ? <VaultImage file={s} className="w-full h-full" fit="contain" alt={label} />
              : <span className="text-xs text-navy-400">Empty</span>}
        </div>
        <div className="flex gap-1 mt-1">
          {<button type="button" className="btn-white text-xs flex-1 min-h-[40px] justify-center" onClick={() => scan(side)} data-scan={side}><ScanLine size={13} /> Scan</button>}
          <button type="button" className="btn-white text-xs flex-1 min-h-[40px] justify-center" onClick={() => choose(side)}><ImagePlus size={13} /> {isNative ? 'Photo / PDF' : 'Choose file'}</button>
        </div>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-[62] bg-black/60 flex items-end sm:items-center justify-center" role="dialog" aria-label={doc ? 'Edit document' : 'Add document'} data-vault-editor="">
      <div className="w-full sm:max-w-lg max-h-[95vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-white dark:bg-navy-900 p-5 space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="flex-1 font-bold text-navy-900 dark:text-white">{doc ? 'Edit document' : 'Add document'}</h2>
          <button type="button" className="w-10 h-10 rounded-xl flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10" onClick={onClose} aria-label="Close"><X size={20} /></button>
        </div>

        <Field label="Whose document is it?">
          <select className={inputCls} value={personId} onChange={e => setPersonId(e.target.value)}>{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </Field>

        <div>
          <span className="block text-xs font-semibold text-navy-600 dark:text-white/65 mb-1">Type</span>
          <div className="flex flex-wrap gap-1.5">
            {TYPES.map(x => (
              <button key={x.id} type="button" onClick={() => { setType(x.id); if (!doc) setDays(x.days.join(', ')); }} aria-pressed={type === x.id}
                className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold border ${type === x.id ? 'border-gold-400 bg-gold-500/10 text-navy-900 dark:text-white' : 'border-navy-200 dark:border-white/15 text-navy-600 dark:text-white/70'}`}>{x.icon} {x.label}</button>
            ))}
          </div>
        </div>

        {type === 'insurance_card' && (
          <Field label="Kind"><select className={inputCls} value={subtype} onChange={e => setSubtype(e.target.value)}><option value="">—</option>{t.subtypes.map(s => <option key={s} value={s}>{s}</option>)}</select></Field>
        )}

        <div className="flex gap-2">{slotUi('front', t.front)}{t.back && slotUi('back', t.back)}</div>
        {reading && <p className="text-xs text-navy-500 dark:text-white/50 flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> Reading the text on this phone…</p>}
        {isNative && !reading && Object.keys(suggested).length > 0 && <p className="text-xs rounded-xl bg-gold-500/10 px-3 py-2 text-navy-800 dark:text-white/85">Filled in from the picture, on this phone only. Check every field before saving.</p>}

        <Field label="Title"><input className={inputCls} value={effectiveTitle} onChange={e => { setTitle(e.target.value); setTitleTouched(true); }} maxLength={120} /></Field>
        <Field label="Name on the document" suggested={suggested.holder}><input className={inputCls} value={holder} onChange={e => setHolder(e.target.value)} maxLength={120} autoComplete="off" /></Field>
        <Field label="Number" suggested={suggested.number}><input className={inputCls} value={number} onChange={e => setNumber(e.target.value)} maxLength={60} autoComplete="off" inputMode="text" /></Field>
        <Field label="Issued by"><input className={inputCls} value={issuer} onChange={e => setIssuer(e.target.value)} maxLength={120} /></Field>
        <div className="flex gap-2">
          <div className="flex-1"><Field label="Issued" suggested={suggested.issuedOn}><input type="date" className={inputCls} value={issuedOn} onChange={e => setIssuedOn(e.target.value)} /></Field></div>
          {t.hasExpiry && <div className="flex-1"><Field label="Expires" suggested={suggested.expiresOn}><input type="date" className={inputCls} value={expiresOn} onChange={e => setExpiresOn(e.target.value)} /></Field></div>}
        </div>
        {t.hasExpiry && (
          <div className="rounded-xl bg-navy-50/60 dark:bg-white/5 p-3">
            <label className="flex items-center gap-2 text-sm font-semibold text-navy-900 dark:text-white"><input type="checkbox" className="accent-amber-500 w-4 h-4" checked={remind} onChange={e => setRemind(e.target.checked)} /> Remind me before it expires</label>
            {remind && <label className="block mt-2"><span className="text-xs text-navy-500 dark:text-white/50">Days before expiry (default {t.days.join(' and ')})</span><input className={`${inputCls} mt-1`} value={days} onChange={e => setDays(e.target.value)} inputMode="numeric" aria-label="Reminder days" /></label>}
          </div>
        )}
        <Field label="Notes"><textarea className={`${inputCls} min-h-[64px]`} value={notes} onChange={e => setNotes(e.target.value)} maxLength={2000} /></Field>

        <div className="flex gap-2 pt-1">
          <button type="button" className="btn-white flex-1 justify-center py-2.5" onClick={save} disabled={saving} data-save="">{saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save</button>
          <button type="button" className="btn-ghost px-4" onClick={onClose} disabled={saving}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
