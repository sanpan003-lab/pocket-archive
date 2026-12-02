import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import VaultImage from './VaultImage';
import { isNative } from '../../lib/platform';
import { Vault } from '../../native/vault';

/**
 * "Show card": the picture full screen on black, brightness at the maximum and the screen kept on (restored on close).
 * Swipe sideways for the other side. FLAG_SECURE is already on for every Vault screen.
 */
export default function ShowCard({ doc, offline, onClose }) {
  const [i, setI] = useState(0);
  const start = useRef(null);
  const files = doc.files;

  useEffect(() => {
    if (!isNative) return undefined;
    Vault.showCard({ on: true }).catch(() => {});
    return () => { Vault.showCard({ on: false }).catch(() => {}); };
  }, []);

  const go = d => setI(n => Math.min(files.length - 1, Math.max(0, n + d)));
  const onTouchEnd = e => {
    if (start.current == null) return;
    const dx = e.changedTouches[0].clientX - start.current;
    start.current = null;
    if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
  };

  return (
    <div className="fixed inset-0 z-[70] bg-black flex items-center justify-center select-none" onTouchStart={e => { start.current = e.touches[0].clientX; }} onTouchEnd={onTouchEnd} data-show-card-screen="" role="dialog" aria-label="Show card">
      <VaultImage file={files[i]} ownerId={doc.sharedWithMe ? doc.ownerId : undefined} offline={offline} className="max-w-full max-h-full w-full h-full" fit="contain" alt={files[i]?.side || 'card'} />
      <button type="button" className="absolute top-3 right-3 w-11 h-11 rounded-full bg-white/15 text-white flex items-center justify-center" onClick={onClose} aria-label="Close card"><X size={22} /></button>
      {files.length > 1 && (
        <div className="absolute bottom-6 left-0 right-0 flex items-center justify-center gap-2">
          {files.map((f, n) => <button key={f.id} type="button" onClick={() => setI(n)} className={`h-2.5 rounded-full transition-all ${n === i ? 'w-6 bg-white' : 'w-2.5 bg-white/40'}`} aria-label={`Side ${n + 1}`} />)}
        </div>
      )}
    </div>
  );
}
