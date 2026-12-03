import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { retryQuickNote } from '../../lib/api';
import { NOTE_UPDATED } from '../../lib/opsQueue';

/**
 * Shown when the AI couldn't organize a capture (after the server's automatic retry). The note itself was
 * saved (transcript / typed text kept); tapping re-runs transcription + organizing. Same in full and Lite.
 */
export default function RetryBadge({ note, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function retry(e) {
    e.stopPropagation();
    if (busy) return;
    setBusy(true); setFailed(false);
    try {
      const res = await retryQuickNote(note.id);
      const saved = res?.note;
      if (saved?.id) { onChanged?.(saved); window.dispatchEvent(new CustomEvent(NOTE_UPDATED, { detail: saved })); }
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  return (
    <button type="button" className="badge badge-orange inline-flex items-center gap-1 cursor-pointer" onClick={retry} disabled={busy}
      aria-label="Couldn't organize — tap to retry">
      <RotateCcw size={11} className={busy ? 'animate-spin' : ''} />
      {busy ? 'Organizing…' : failed ? "Still couldn't organize — tap to retry" : "Couldn't organize — tap to retry"}
    </button>
  );
}
