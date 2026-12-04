import { useCallback, useEffect, useRef, useState } from 'react';
import { X, Camera, Trash2, RotateCcw, ChevronLeft, ChevronRight, Plus, Check, Images, Loader2, Zap, ZapOff, AlertTriangle } from 'lucide-react';
import { loadCv, detectQuad, warpPage, enhance, canvasToBlob, wipeCanvas, quadOk, quadShift, FULL_FRAME } from '../../lib/scan/scanEngine';

// Web document scanner (2.15.1): rear camera, automatic edge detection with a visible outline, auto-crop + perspective fix,
// Color / B&W / Original, several pages (add, reorder, retake, delete). Pictures live in memory only — nothing is stored
// in the browser (no cache, no IndexedDB), which is what the Vault needs. No camera → "Take Photo" / photo library.

const FILTERS = [{ id: 'color', label: 'Color' }, { id: 'bw', label: 'B&W' }, { id: 'original', label: 'Original' }];
const STABLE_FRAMES = 5;      // the outline must hold still this many checks (~1.2 s) before the auto shot
const CHECK_MS = 240;
let nextId = 1;

const decode = blob => createImageBitmap(blob, { imageOrientation: 'from-image' });
async function frameCanvas(source, maxSide = 2400) {
  const w = source.videoWidth || source.width, h = source.videoHeight || source.height;
  const k = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return c;
}

export default function ScannerModal({ mode = 'pages', pageLimit = 30, title = 'Scan a document', vault = false, onDone, onCancel }) {
  const single = mode === 'single';
  const [stage, setStage] = useState('starting');       // starting | camera | review | fallback
  const [cvState, setCvState] = useState('loading');    // loading | ready | failed
  const [pages, setPages] = useState([]);
  const [sel, setSel] = useState(0);
  const [retakeId, setRetakeId] = useState(null);
  const [filter, setFilter] = useState('color');
  const [auto, setAuto] = useState(true);
  const [aspect, setAspect] = useState(4 / 3);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(false);
  const [quadNow, setQuadNow] = useState(false);

  const videoRef = useRef(null);
  const overlayRef = useRef(null);
  const scratch = useRef(null);
  const cvRef = useRef(null);
  const streamRef = useRef(null);
  const timer = useRef(null);
  const quad = useRef(null);
  const stable = useRef(0);
  const capturing = useRef(false);
  const pagesRef = useRef([]);
  const stageRef = useRef('starting');
  const autoRef = useRef(true);
  const filterRef = useRef('color');
  const retakeRef = useRef(null);
  const alive = useRef(true);
  useEffect(() => { pagesRef.current = pages; stageRef.current = stage; autoRef.current = auto; filterRef.current = filter; retakeRef.current = retakeId; });

  // ── OpenCV (downloaded now, not at app start) ────────────────────────
  useEffect(() => {
    alive.current = true;
    loadCv().then(({ cv }) => { if (alive.current) { cvRef.current = cv; setCvState('ready'); } }).catch(() => { if (alive.current) setCvState('failed'); });
    return () => { alive.current = false; };
  }, []);

  // ── camera ───────────────────────────────────────────────────────────
  const stopCamera = useCallback(() => {
    clearTimeout(timer.current);
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const startCamera = useCallback(async () => {
    setMessage(''); stable.current = 0; quad.current = null; capturing.current = false;
    if (!navigator.mediaDevices?.getUserMedia) { setStage('fallback'); setMessage('This browser can’t open the camera here.'); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      if (!alive.current) { stream.getTracks().forEach(t => t.stop()); return; }
      streamRef.current = stream;
      const v = videoRef.current;
      v.srcObject = stream;
      await v.play().catch(() => {});
      if (v.videoWidth) setAspect(v.videoWidth / v.videoHeight);
      setStage('camera');
    } catch (err) {
      if (!alive.current) return;
      setStage('fallback');
      setMessage(err?.name === 'NotAllowedError' || err?.name === 'SecurityError'
        ? 'The camera is blocked. Allow it for this app (iPhone: Settings → Safari → Camera), or take a photo instead.'
        : 'No camera is available here. Take a photo instead.');
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(startCamera, 0);
    return () => { clearTimeout(t); stopCamera(); };
  }, [startCamera, stopCamera]);

  // ── pages ────────────────────────────────────────────────────────────
  const renderPage = useCallback(async (frameBlob, q, flt) => {
    const cv = cvRef.current;
    const bmp = await decode(frameBlob);
    const src = await frameCanvas(bmp);
    bmp.close?.();
    let out;
    try {
      out = cv && q ? warpPage(cv, src, q) : src;
      if (cv) enhance(cv, out, flt);
      return await canvasToBlob(out);
    } finally { if (out && out !== src) wipeCanvas(out); wipeCanvas(src); }
  }, []);

  const addOrReplace = useCallback(async (frameBlob, q, flt) => {
    const out = await renderPage(frameBlob, q, flt);
    const page = { id: nextId++, frame: frameBlob, quad: q, filter: flt, out, url: URL.createObjectURL(out) };
    const prev = pagesRef.current;
    const at = prev.findIndex(p => p.id === retakeRef.current);
    if (at >= 0) { URL.revokeObjectURL(prev[at].url); const next = [...prev]; next[at] = page; setPages(next); setSel(at); }
    else { setPages([...prev, page]); setSel(prev.length); }
    setRetakeId(null);
    setStage('review');
  }, [renderPage]);

  // A picture from the camera feed (or an imported one) → find the page, straighten, enhance
  const processSource = useCallback(async source => {
    setBusy(true); setMessage('');
    try {
      const frame = source instanceof HTMLCanvasElement ? source : await frameCanvas(source);
      const cv = cvRef.current;
      let q = null;
      if (cv) q = detectQuad(cv, frame, scratch.current || (scratch.current = document.createElement('canvas')), 640);
      if (!q) q = quad.current && quadOk(quad.current) ? quad.current : null;
      const blob = await canvasToBlob(frame, 'image/jpeg', 0.92);
      wipeCanvas(frame);
      if (!q) setMessage(cv ? 'Couldn’t find the page edges — the whole picture was used. Retake with a darker background, or keep this.' : 'The page-finder isn’t available — the whole picture was used.');
      await addOrReplace(blob, q || FULL_FRAME, filterRef.current);
    } catch (err) {
      setMessage(err?.message || 'That picture couldn’t be processed');
    } finally { setBusy(false); capturing.current = false; }
  }, [addOrReplace]);

  const capture = useCallback(async () => {
    const v = videoRef.current;
    if (!v?.videoWidth || capturing.current) return;
    capturing.current = true;
    setFlash(true); setTimeout(() => setFlash(false), 160);
    const snap = await frameCanvas(v); // grab the frame BEFORE the camera stops (a stopped video has no picture)
    stopCamera();
    await processSource(snap);
  }, [processSource, stopCamera]);

  // live edge check: outline on the preview; the shot is taken itself once it holds still
  useEffect(() => {
    if (stage !== 'camera' || cvState !== 'ready') return undefined;
    let stop = false;
    const tick = () => {
      if (stop || stageRef.current !== 'camera') return;
      const v = videoRef.current, o = overlayRef.current, cv = cvRef.current;
      if (v?.videoWidth && o && cv && !capturing.current) {
        const q = detectQuad(cv, v, scratch.current || (scratch.current = document.createElement('canvas')));
        const rect = o.getBoundingClientRect();
        if (o.width !== Math.round(rect.width)) { o.width = Math.round(rect.width); o.height = Math.round(rect.height); }
        const g = o.getContext('2d');
        g.clearRect(0, 0, o.width, o.height);
        const steady = q && quad.current && quadShift(q, quad.current) < 0.03;
        stable.current = steady ? stable.current + 1 : 0;
        quad.current = q;
        setQuadNow(!!q);
        if (q) {
          const done = Math.min(1, stable.current / STABLE_FRAMES);
          g.lineWidth = 4; g.lineJoin = 'round';
          g.strokeStyle = done >= 1 ? '#22c55e' : `rgb(${Math.round(250 - 200 * done)},${Math.round(200 + 20 * done)},${Math.round(40 + 40 * done)})`;
          g.fillStyle = done >= 1 ? 'rgba(34,197,94,0.18)' : 'rgba(250,204,21,0.12)';
          g.beginPath();
          q.forEach((p, i) => (i ? g.lineTo(p.x * o.width, p.y * o.height) : g.moveTo(p.x * o.width, p.y * o.height)));
          g.closePath(); g.fill(); g.stroke();
          if (autoRef.current && stable.current >= STABLE_FRAMES) { capture(); return; }
        }
      }
      timer.current = setTimeout(tick, CHECK_MS);
    };
    timer.current = setTimeout(tick, CHECK_MS);
    return () => { stop = true; clearTimeout(timer.current); };
  }, [stage, cvState, capture]);

  // ── imported / "Take Photo" pictures ─────────────────────────────────
  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true); setMessage('');
    try {
      if (cvState === 'loading') { await loadCv().catch(() => {}); }
      stopCamera();
      const bmp = await decode(file);
      await processSource(bmp);
      bmp.close?.();
    } catch { setMessage('That picture couldn’t be opened.'); setBusy(false); }
  }

  // ── review actions ───────────────────────────────────────────────────
  const setPageFilter = async (flt, all = false) => {
    setFilter(flt); setBusy(true);
    try {
      const targets = all ? pagesRef.current : pagesRef.current.filter((_, i) => i === sel);
      const updated = {};
      for (const p of targets) { const out = await renderPage(p.frame, p.quad, flt); updated[p.id] = { out, url: URL.createObjectURL(out) }; }
      setPages(prev => prev.map(p => { if (!updated[p.id]) return p; URL.revokeObjectURL(p.url); return { ...p, filter: flt, ...updated[p.id] }; }));
    } catch (err) { setMessage(err?.message || 'Couldn’t change that'); } finally { setBusy(false); }
  };
  const move = d => {
    const j = sel + d;
    if (j < 0 || j >= pages.length) return;
    const n = [...pages]; [n[sel], n[j]] = [n[j], n[sel]];
    setPages(n); setSel(j);
  };
  const remove = () => {
    const gone = pages[sel];
    if (!gone) return;
    URL.revokeObjectURL(gone.url);
    const n = pages.filter((_, i) => i !== sel);
    setPages(n); setSel(Math.max(0, Math.min(sel, n.length - 1)));
    if (!n.length) { setStage('starting'); startCamera(); }
  };
  const retake = () => { setRetakeId(pages[sel]?.id ?? null); setStage('starting'); startCamera(); };
  const addPage = () => { setRetakeId(null); setStage('starting'); startCamera(); };

  const finish = () => { const out = pages.map(p => p.out); cleanup(); onDone(out); };
  const cancel = () => { cleanup(); onCancel(); };
  function cleanup() { stopCamera(); pagesRef.current.forEach(p => URL.revokeObjectURL(p.url)); wipeCanvas(scratch.current); }
  useEffect(() => () => { pagesRef.current.forEach(p => URL.revokeObjectURL(p.url)); }, []);
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') cancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const cur = pages[sel];
  const canAdd = !single && pages.length < pageLimit;
  const btn = 'min-h-[44px] px-3 rounded-xl text-sm font-medium flex items-center justify-center gap-1.5 disabled:opacity-40';
  const fileInputs = (
    <>
      <input id="scan-take" type="file" accept="image/*" capture="environment" className="hidden" onChange={onFile} data-scan-take="" />
      <input id="scan-pick" type="file" accept="image/*" className="hidden" onChange={onFile} data-scan-pick="" />
    </>
  );

  return (
    <div className="fixed inset-0 z-[400] bg-black text-white flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]" role="dialog" aria-modal="true" aria-label={title} data-scanner={stage} data-scanner-cv={cvState}>
      {fileInputs}
      <header className="flex items-center gap-2 px-3 h-14 shrink-0">
        <button type="button" className="w-11 h-11 rounded-xl flex items-center justify-center hover:bg-white/10" onClick={cancel} aria-label="Close scanner" data-scan-close=""><X size={22} /></button>
        <h2 className="flex-1 min-w-0 truncate font-semibold text-[15px]">{title}{!single && pages.length ? ` · ${pages.length} page${pages.length > 1 ? 's' : ''}` : ''}</h2>
        {stage === 'camera' && (
          <button type="button" className={`${btn} ${auto ? 'bg-white/15' : 'bg-white/5 text-white/60'}`} onClick={() => setAuto(a => !a)} aria-pressed={auto} data-scan-auto="">{auto ? <Zap size={15} /> : <ZapOff size={15} />} Auto</button>
        )}
      </header>

      {message && <p className="mx-3 mb-2 text-xs rounded-xl bg-amber-500/20 text-amber-100 px-3 py-2 flex items-start gap-1.5" role="status" data-scan-message=""><AlertTriangle size={13} className="mt-0.5 shrink-0" /> {message}</p>}
      {vault && <p className="mx-3 mb-2 text-[11px] text-white/50">Stays on this device until you save it in the Vault. Nothing is stored in the browser or sent for reading.</p>}

      {/* camera */}
      <div className={`flex-1 min-h-0 flex items-center justify-center ${stage === 'camera' || stage === 'starting' ? '' : 'hidden'}`}>
        <div className="relative" style={{ aspectRatio: aspect, width: `min(100%, calc(62vh * ${aspect}))` }}>
          <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 w-full h-full object-cover rounded-2xl bg-neutral-900" data-scan-video="" />
          <canvas ref={overlayRef} className="absolute inset-0 w-full h-full pointer-events-none" data-scan-overlay="" />
          {flash && <div className="absolute inset-0 bg-white rounded-2xl opacity-80" />}
          {stage === 'starting' && <div className="absolute inset-0 flex items-center justify-center text-white/70"><Loader2 className="animate-spin" /></div>}
          {stage === 'camera' && (
            <p className="absolute bottom-2 inset-x-2 text-center text-xs text-white/80 drop-shadow" data-scan-hint="">
              {cvState === 'loading' ? 'Getting the page-finder ready…' : cvState === 'failed' ? 'Page-finder unavailable — tap the shutter' : quadNow ? (auto ? 'Hold still…' : 'Page found — tap the shutter') : 'Put the page on a dark surface'}
            </p>
          )}
        </div>
      </div>

      {/* fallback: no camera */}
      {stage === 'fallback' && (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-6 gap-3" data-scan-fallback="">
          <Camera size={40} className="text-white/40" />
          <p className="text-sm text-white/70 max-w-xs">{message || 'The camera isn’t available.'}</p>
          <label htmlFor="scan-take" className={`${btn} bg-white text-black w-56 cursor-pointer`} data-scan-takephoto=""><Camera size={16} /> Take Photo</label>
          <label htmlFor="scan-pick" className={`${btn} bg-white/10 w-56 cursor-pointer`}><Images size={16} /> Choose from library</label>
          <button type="button" className={`${btn} text-white/60`} onClick={startCamera}>Try the camera again</button>
        </div>
      )}

      {/* review */}
      {stage === 'review' && cur && (
        <div className="flex-1 min-h-0 flex flex-col" data-scan-review="">
          <div className="flex-1 min-h-0 flex items-center justify-center px-3">
            <img src={cur.url} alt={`Page ${sel + 1}`} className="max-h-full max-w-full object-contain rounded-lg bg-white" data-scan-preview="" />
          </div>
          <div className="px-3 pt-2 flex items-center justify-center gap-1.5" role="group" aria-label="Enhance">
            {FILTERS.map(f => (
              <button key={f.id} type="button" className={`${btn} ${cur.filter === f.id ? 'bg-white text-black' : 'bg-white/10'}`} onClick={() => setPageFilter(f.id)} disabled={busy} data-scan-filter={f.id}>{f.label}</button>
            ))}
            {pages.length > 1 && <button type="button" className={`${btn} bg-white/10 text-xs`} onClick={() => setPageFilter(cur.filter, true)} disabled={busy} data-scan-filter-all="">All pages</button>}
          </div>
          {pages.length > 0 && !single && (
            <ul className="flex gap-2 overflow-x-auto px-3 py-2" aria-label="Pages" data-scan-strip="">
              {pages.map((p, i) => (
                <li key={p.id}><button type="button" onClick={() => setSel(i)} className={`block w-14 h-[72px] rounded-lg overflow-hidden border-2 ${i === sel ? 'border-white' : 'border-transparent opacity-70'}`} aria-label={`Page ${i + 1}`} data-scan-thumb={i}><img src={p.url} alt="" className="w-full h-full object-cover bg-white" /></button></li>
              ))}
            </ul>
          )}
          <div className="px-3 pb-2 flex items-center justify-center gap-1.5 flex-wrap">
            {!single && <button type="button" className={`${btn} bg-white/10`} onClick={() => move(-1)} disabled={sel === 0} aria-label="Move page earlier" data-scan-left=""><ChevronLeft size={17} /></button>}
            {!single && <button type="button" className={`${btn} bg-white/10`} onClick={() => move(1)} disabled={sel >= pages.length - 1} aria-label="Move page later" data-scan-right=""><ChevronRight size={17} /></button>}
            <button type="button" className={`${btn} bg-white/10`} onClick={retake} data-scan-retake=""><RotateCcw size={15} /> Retake</button>
            <button type="button" className={`${btn} bg-white/10 text-red-300`} onClick={remove} data-scan-delete=""><Trash2 size={15} /> Delete</button>
          </div>
        </div>
      )}

      <footer className="shrink-0 px-3 pb-3 pt-1 flex items-center gap-2">
        {stage === 'camera' && (
          <>
            <label htmlFor="scan-pick" className={`${btn} bg-white/10 w-24 cursor-pointer`} data-scan-library=""><Images size={16} /> Library</label>
            <button type="button" className="mx-auto w-[72px] h-[72px] rounded-full border-4 border-white flex items-center justify-center active:scale-95" onClick={capture} aria-label="Take the picture" data-scan-shutter=""><span className="w-14 h-14 rounded-full bg-white" /></button>
            <span className="w-24 text-right text-xs text-white/60">{pages.length ? <button type="button" className={`${btn} bg-white/10 w-full`} onClick={() => { stopCamera(); setRetakeId(null); setStage('review'); }}>Back</button> : ''}</span>
          </>
        )}
        {stage === 'review' && (
          <>
            {canAdd ? <button type="button" className={`${btn} bg-white/10 flex-1`} onClick={addPage} data-scan-add=""><Plus size={16} /> Add page</button> : <span className="flex-1" />}
            <button type="button" className={`${btn} bg-white text-black flex-1 font-semibold`} onClick={finish} disabled={busy || !pages.length} data-scan-done=""><Check size={17} /> {single ? 'Use this' : `Done (${pages.length})`}</button>
          </>
        )}
        {busy && <Loader2 size={18} className="animate-spin text-white/70" aria-label="Working" />}
        {stage === 'review' && <span className="sr-only" data-scan-pages={pages.length}>{pages.length} pages</span>}
      </footer>
    </div>
  );
}
