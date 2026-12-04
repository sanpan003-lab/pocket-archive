import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Plus, Mic, Type, ListChecks, Image as ImageIcon, Brush, Camera, ScanLine } from 'lucide-react';
import { useAppearance, useHaptics } from '../../context/appearanceStore';
import { useFabHidden, notifyQuickChanged } from '../../lib/uiBus';
import { canRunActions, confirmWithAction, undoPhoneAction } from '../../lib/phoneActions';
import { decideQuickNote, undoQuickNote, createDocumentNote } from '../../lib/api';
import { isNative } from '../../lib/platform';
import { captureDocumentNote, pickFiles, imageThumb, scanWebNewDocument } from '../../lib/attachments';
import QuickToast from '../quick/QuickToast';
import { confirmationFor } from '../quick/quickMeta';
import NoteComposer from './NoteComposer';
import ImageComposer from './ImageComposer';
import DrawingComposer from './DrawingComposer';

// Bottom → top as the menu fans upward (Voice closest to the button)
const OPTIONS = [
  { key: 'voice',   label: 'Voice',   icon: Mic },
  { key: 'text',    label: 'Text',    icon: Type },
  { key: 'list',    label: 'List',    icon: ListChecks },
  { key: 'image',   label: 'Image',   icon: ImageIcon },
  { key: 'camera',  label: 'Camera',  icon: Camera },
  // Android: ML Kit scanner. Web / iPhone Home Screen app: the in-page scanner (2.15.1)
  { key: 'scan', label: 'Scan document', icon: ScanLine },
  { key: 'drawing', label: 'Drawing', icon: Brush },
];

const CAPTURE_ROUTES = /^\/(quick(\/.*)?|projects(\/.*)?|lists|shared)$/;

/**
 * Google Keep-style "+" button: speed dial with Voice / Text / List / Image /
 * Drawing. Shown on Quick Capture, Inbox and Projects (or everywhere).
 */
export default function CreateMenu() {
  const { settings, motion } = useAppearance();
  const haptic = useHaptics();
  const hidden = useFabHidden();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [composer, setComposer] = useState(null);   // 'text' | 'list' | 'image' | 'drawing'
  const [toast, setToast] = useState(null);
  const dismissToast = useCallback(() => setToast(null), []);

  const showHere = settings.behavior.createButton === 'everywhere' || CAPTURE_ROUTES.test(pathname);
  const opened = /^\/quick\/qn_/.test(pathname);    // a note is open on top

  useEffect(() => {
    if (!open) return undefined;
    const onKey = e => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  function pick(key) {
    setOpen(false);
    setToast(null); // don't cover the next editor's Save button
    haptic(10);
    if (key === 'voice') {
      // Already on Quick Capture: start there; otherwise go and start
      if (pathname === '/quick') window.dispatchEvent(new CustomEvent('pa:start-voice'));
      else navigate('/quick?voice=1');
      return;
    }
    if (key === 'camera' || key === 'scan') { capture(key); return; }
    setComposer(key);
  }

  /** Camera / Scan document → a new note with the photo or scan attached, read as a document */
  async function capture(kind) {
    try {
      let result;
      if (isNative) {
        result = await captureDocumentNote(kind);   // the app's queue uploads it (works offline too)
      } else if (kind === 'scan') {
        const fd = await scanWebNewDocument();
        if (!fd) return;
        setToast({ id: Date.now(), icon: '📤', text: 'Uploading the scan…', tone: 'queued', duration: 120000 });
        result = await createDocumentNote(fd, pr => { if (pr >= 100) setToast({ id: Date.now(), icon: '🔎', text: 'Reading the document…', tone: 'queued', duration: 120000 }); });
      } else {
        const [file] = await pickFiles({ accept: 'image/*', multiple: false, capture: 'environment' });
        if (!file) return;
        setToast({ id: Date.now(), icon: '📤', text: 'Uploading the photo…', tone: 'queued', duration: 120000 });
        const fd = new FormData();
        fd.append('kind', 'camera');
        fd.append('clientId', window.crypto?.randomUUID ? window.crypto.randomUUID() : `c_${Date.now()}`);
        const thumb = await imageThumb(file);
        if (thumb) fd.append('thumb', thumb, 'thumb.jpg');
        fd.append('file', file, file.name || 'photo.jpg');
        result = await createDocumentNote(fd, p => { if (p >= 100) setToast({ id: Date.now(), icon: '🔎', text: 'Reading the document…', tone: 'queued', duration: 120000 }); });
      }
      if (!result) { setToast(null); return; }
      if (result.queued) {
        setToast({ id: Date.now(), icon: '📥', text: 'Saved on this phone — it uploads when you’re back online', tone: 'queued', duration: 8000 });
        return;
      }
      saved(result);
    } catch (err) {
      setToast({ id: Date.now(), icon: '⚠️', text: err.response?.data?.error || err.message || 'That didn’t work', tone: 'review', duration: 8000 });
    }
  }

  async function saved(result) {
    setComposer(null);
    const note = result.note;
    notifyQuickChanged(note);
    // A phone command ("set a timer for 10 minutes"): run it here, show what happened
    if (result.phoneAction && canRunActions) {
      const conf = await confirmWithAction(result);
      const undoAction = conf?.undo;
      setToast({ ...conf, id: Date.now(), duration: 30000, actions: [
        ...(note.type !== 'action' ? [{ label: 'Open', onClick: () => navigate(`/quick/${note.id}`) }] : [{ label: 'Actions', onClick: () => navigate('/quick/actions') }]),
        ...(undoAction ? [{ label: 'Undo', onClick: async () => { const r = await undoPhoneAction(undoAction); setToast({ id: Date.now(), icon: '↩️', text: r?.text || 'Undone', detail: r?.detail, tone: 'queued', duration: 8000 }); } }] : []),
      ] });
      notifyQuickChanged();
      return;
    }
    const conf = result.confirmation || confirmationFor(note) || { icon: '📝', text: 'Saved', tone: 'success' };
    const actions = [];
    if (note.status === 'pending_decision') {
      actions.push({ label: 'Yes', onClick: async () => { const r = await decideQuickNote(note.id, 'yes'); notifyQuickChanged(r.note); setToast({ id: Date.now(), ...(r.confirmation || { icon: '✅', text: 'Added', tone: 'success' }) }); } });
      actions.push({ label: 'New note', onClick: async () => { const r = await decideQuickNote(note.id, 'new'); notifyQuickChanged(r.note); } });
    } else {
      if (note.kind !== 'append') actions.push({ label: 'Open', onClick: () => navigate(`/quick/${note.id}`) });
      actions.push({ label: 'Undo', onClick: async () => { await undoQuickNote(note.id); notifyQuickChanged(); setToast({ id: Date.now(), icon: '↩️', text: 'Undone', tone: 'queued' }); } });
      if (note.appliedTo && note.appendConfirmation?.movable !== false) actions.push({ label: 'Move', onClick: () => navigate(`/quick/inbox?move=${note.id}`) });
    }
    setToast({ ...conf, id: Date.now(), duration: note.status === 'pending_decision' ? 120000 : 30000, actions });
  }

  const animate = motion === 'full';
  const visible = showHere && !hidden && !opened;

  return (
    <>
      <QuickToast toast={toast} onDismiss={dismissToast} />

      {visible && (
        <>
          {open && (
            <div className={`fixed inset-0 z-[118] bg-black/35 ${animate ? 'backdrop-blur-[2px] note-anim-fade' : ''}`} onClick={() => setOpen(false)} aria-hidden="true" />
          )}
          {/* The wrapper lets taps through: only the button and the open menu catch them
              (a closed, invisible menu must never block what's underneath, e.g. "Done") */}
          <div className="fixed z-[119] right-4 sm:right-6 bottom-[max(1.25rem,calc(env(safe-area-inset-bottom)+1rem))] flex flex-col items-end gap-3 pointer-events-none">
            <ul id="create-menu" className={`flex flex-col-reverse items-end gap-2.5 ${open ? 'pointer-events-auto' : 'invisible'}`} aria-hidden={!open} role="menu" aria-label="Create">
              {OPTIONS.map((o, i) => (
                <li key={o.key} role="none">
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={open ? 0 : -1}
                    className="fab-pill"
                    onClick={() => pick(o.key)}
                    style={{
                      opacity: open ? 1 : 0,
                      transform: open ? 'none' : `translateY(${animate ? 12 + i * 6 : 0}px) scale(${animate ? 0.9 : 1})`,
                      transitionDelay: open && animate ? `${i * 35}ms` : '0ms',
                    }}
                  >
                    <span className="fab-pill-icon"><o.icon size={17} /></span>
                    {o.label}
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="fab pointer-events-auto"
              onClick={() => { setOpen(o => !o); haptic(10); }}
              aria-label={open ? 'Close create menu' : 'Create'}
              aria-expanded={open}
              aria-controls="create-menu"
            >
              <Plus size={28} style={{ transform: open ? 'rotate(45deg)' : 'none', transition: animate ? 'transform .2s ease' : 'none' }} />
            </button>
          </div>
        </>
      )}

      {(composer === 'text' || composer === 'list') && <NoteComposer mode={composer} onClose={() => setComposer(null)} onSaved={saved} />}
      {composer === 'image' && <ImageComposer onClose={() => setComposer(null)} onSaved={saved} />}
      {composer === 'drawing' && <DrawingComposer onClose={() => setComposer(null)} onSaved={saved} />}
    </>
  );
}
