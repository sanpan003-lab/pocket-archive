import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { registerScanHost } from '../../lib/scan/scanBus';

// The scanner (and, later, OpenCV.js) is downloaded the first time someone opens it — never at app start.
const ScannerModal = lazy(() => import('./ScannerModal'));

/** Mounted once in the app; `scanWeb()` (lib/scan/scanBus) opens the scanner through it */
export default function ScannerHost() {
  const [req, setReq] = useState(null);
  useEffect(() => registerScanHost(r => setReq(prev => { prev?.resolve(null); return r; })), []);
  const finish = useCallback(result => { setReq(r => { r?.resolve(result); return null; }); }, []);
  if (!req) return null;
  return (
    <Suspense fallback={<div className="fixed inset-0 z-[400] bg-black text-white/70 flex items-center justify-center text-sm" role="status">Opening the scanner…</div>}>
      <ScannerModal {...req} onDone={pages => finish({ pages })} onCancel={() => finish(null)} />
    </Suspense>
  );
}
