// How any screen opens the web scanner (2.15.1): `await scanWeb({...})` → { pages: Blob[] (JPEG, straightened) } or null when cancelled.
// The scanner itself (and OpenCV.js) is only downloaded when this is called — ScannerHost loads it on demand.
import { isNative } from '../platform';

let host = null;
export function registerScanHost(fn) { host = fn; return () => { if (host === fn) host = null; }; }

/** The Android app keeps its own (ML Kit) scanner; everything else uses this one */
export const webScannerWanted = () => !isNative;

/**
 * options: { mode: 'pages' | 'single', pageLimit = 30, title, vault = false, startWith? }
 * vault: the pictures stay in memory only (no cache, no storage) and are meant for the Vault upload.
 */
export function scanWeb(options = {}) {
  return new Promise(resolve => {
    if (!host) { resolve(null); return; }
    host({ mode: 'pages', pageLimit: 30, ...options, resolve });
  });
}
