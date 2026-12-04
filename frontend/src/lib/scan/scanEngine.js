// Web document scanner engine (2.15.1): edge detection, perspective fix and "enhance", with OpenCV.js
// (@techstark/opencv-js, free, runs entirely in the browser — nothing is uploaded for processing).
// The library is ~10 MB, so it is downloaded only when a scanner is opened (loadCv below).
// Nothing here touches storage: frames and pages live in memory only (the Vault relies on that).

// The library is a classic (UMD) script, so it is loaded with a <script> tag from its own hashed file — NOT bundled: the bundler's
// CommonJS wrapper makes the module "thenable", and awaiting it never finishes. The file is only requested when a scanner opens.
import cvUrl from '@techstark/opencv-js/dist/opencv.js?url';

let cvPromise = null;

/** Load OpenCV.js once → { cv } (wrapped on purpose: the cv Module has a .then, and resolving a promise with it would loop forever) */
export function loadCv() {
  if (!cvPromise) {
    cvPromise = new Promise((resolve, reject) => {
      const ready = () => (typeof window.cv?.Mat === 'function');
      if (ready()) { resolve({ cv: window.cv }); return; }
      const s = document.createElement('script');
      s.async = true;
      s.src = cvUrl;
      s.onerror = () => reject(new Error('The scanner couldn’t be downloaded'));
      s.onload = () => {
        const t0 = Date.now();
        const poll = setInterval(() => {
          if (ready()) { clearInterval(poll); resolve({ cv: window.cv }); }
          else if (Date.now() - t0 > 60000) { clearInterval(poll); reject(new Error('The scanner took too long to start')); }
        }, 50);
      };
      document.head.appendChild(s);
    }).catch(err => { cvPromise = null; throw err; });
  }
  return cvPromise;
}

/** Pull the corners a hair toward the middle: the edge map is a few pixels fat, so the raw outline includes a dark rim of the desk */
export const shrinkQuad = (q, k) => { const cx = q.reduce((a, p) => a + p.x, 0) / 4, cy = q.reduce((a, p) => a + p.y, 0) / 4; return q.map(p => ({ x: cx + (p.x - cx) * k, y: cy + (p.y - cy) * k })); };

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Order 4 points: top-left, top-right, bottom-right, bottom-left */
export function orderCorners(pts) {
  const bySum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
  const byDiff = [...pts].sort((a, b) => (a.y - a.x) - (b.y - b.x));
  return [bySum[0], byDiff[0], bySum[3], byDiff[3]]; // tl, tr, br, bl
}

/** Corner points are normalised (0..1) so they work at any resolution. A quad is usable when it is big enough and not degenerate. */
export function quadOk(q, minArea = 0.12) {
  if (!q || q.length !== 4) return false;
  let area = 0;
  for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4]; area += a.x * b.y - b.x * a.y; }
  area = Math.abs(area) / 2;
  const sides = [dist(q[0], q[1]), dist(q[1], q[2]), dist(q[2], q[3]), dist(q[3], q[0])];
  return area >= minArea && Math.min(...sides) > 0.1;
}

/** How far the corners moved between two detections (0..~1); used to decide the paper is held still */
export const quadShift = (a, b) => (a && b ? Math.max(...a.map((p, i) => dist(p, b[i]))) : 1);

/**
 * Find the document in a canvas/video frame. → 4 normalised corners (tl,tr,br,bl) or null.
 * `src` is drawn to a small scratch canvas first (fast enough to run a few times a second on a phone).
 */
export function detectQuad(cv, src, scratch, width = 360) {
  const sw = src.videoWidth || src.width, sh = src.videoHeight || src.height;
  if (!sw || !sh) return null;
  const w = Math.min(width, sw), h = Math.round((sh * w) / sw);
  scratch.width = w; scratch.height = h;
  scratch.getContext('2d', { willReadFrequently: true }).drawImage(src, 0, 0, w, h);
  const mats = [];
  const keep = m => { mats.push(m); return m; };
  try {
    const rgba = keep(cv.imread(scratch));
    const gray = keep(new cv.Mat());
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    const edges = keep(new cv.Mat());
    cv.Canny(gray, edges, 60, 160);
    const kernel = keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
    cv.dilate(edges, edges, kernel, new cv.Point(-1, -1), 2);
    const contours = keep(new cv.MatVector());
    const hierarchy = keep(new cv.Mat());
    cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    const frameArea = w * h;
    let best = null, bestArea = 0, bigAny = null, bigAnyArea = 0;
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      const area = cv.contourArea(c);
      if (area > frameArea * 0.1) {
        const peri = cv.arcLength(c, true);
        const approx = new cv.Mat();
        cv.approxPolyDP(c, approx, 0.02 * peri, true);
        if (approx.rows === 4 && cv.isContourConvex(approx) && area > bestArea) {
          best = [0, 1, 2, 3].map(k => ({ x: approx.intPtr(k, 0)[0], y: approx.intPtr(k, 0)[1] }));
          bestArea = area;
        }
        approx.delete();
        if (area > bigAnyArea) { bigAny?.delete(); bigAnyArea = area; bigAny = c; continue; }
      }
      c.delete();
    }
    if (!best && bigAny) { // no clean 4-corner outline: the tilted bounding box of the biggest shape
      const r = cv.minAreaRect(bigAny);
      const pts = cv.RotatedRect.points(r);
      best = pts.map(p => ({ x: p.x, y: p.y }));
    }
    bigAny?.delete?.();
    if (!best) return null;
    const q = shrinkQuad(orderCorners(best.map(p => ({ x: Math.min(1, Math.max(0, p.x / w)), y: Math.min(1, Math.max(0, p.y / h)) }))), 0.988);
    return quadOk(q) ? q : null;
  } catch {
    return null;
  } finally {
    mats.forEach(m => { try { m.delete(); } catch { /* already freed */ } });
  }
}

export const FULL_FRAME = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

/** Straighten the page: perspective-correct `srcCanvas` using normalised corners → a new canvas (long side ≤ maxSide) */
export function warpPage(cv, srcCanvas, quad, maxSide = 2000) {
  const w = srcCanvas.width, h = srcCanvas.height;
  const px = quad.map(p => ({ x: p.x * w, y: p.y * h }));
  let outW = Math.max(dist(px[0], px[1]), dist(px[3], px[2]));
  let outH = Math.max(dist(px[0], px[3]), dist(px[1], px[2]));
  const k = Math.min(1, maxSide / Math.max(outW, outH));
  outW = Math.max(16, Math.round(outW * k)); outH = Math.max(16, Math.round(outH * k));
  const src = cv.imread(srcCanvas);
  const dst = new cv.Mat();
  const from = cv.matFromArray(4, 1, cv.CV_32FC2, px.flatMap(p => [p.x, p.y]));
  const to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, outW, 0, outW, outH, 0, outH]);
  const M = cv.getPerspectiveTransform(from, to);
  try {
    cv.warpPerspective(src, dst, M, new cv.Size(outW, outH), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
    const out = document.createElement('canvas');
    out.width = outW; out.height = outH;
    cv.imshow(out, dst);
    return out;
  } finally { [src, dst, from, to, M].forEach(m => { try { m.delete(); } catch { /* ignore */ } }); }
}

/** "Enhance": original | color (even lighting, whiter paper) | bw (clean black-and-white, good for receipts) → the same canvas, edited */
export function enhance(cv, canvas, mode) {
  if (!mode || mode === 'original') return canvas;
  const src = cv.imread(canvas);
  const mats = [src];
  const keep = m => { mats.push(m); return m; };
  try {
    const rgb = keep(new cv.Mat());
    cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
    if (mode === 'bw') {
      const gray = keep(new cv.Mat());
      cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
      const out = keep(new cv.Mat());
      const block = Math.max(15, (Math.round(Math.min(gray.cols, gray.rows) / 40) * 2) + 1);
      cv.adaptiveThreshold(gray, out, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, block, 14);
      cv.imshow(canvas, out);
    } else {
      // flat-field: divide by a heavily blurred copy (removes shadows and a yellow cast), then a little contrast
      const bg = keep(new cv.Mat());
      const k = Math.max(31, (Math.round(Math.max(rgb.cols, rgb.rows) / 12) * 2) + 1);
      cv.GaussianBlur(rgb, bg, new cv.Size(k, k), 0);
      const flat = keep(new cv.Mat());
      cv.divide(rgb, bg, flat, 235);
      const out = keep(new cv.Mat());
      cv.convertScaleAbs(flat, out, 1.12, -6);
      cv.imshow(canvas, out);
    }
    return canvas;
  } finally { mats.forEach(m => { try { m.delete(); } catch { /* ignore */ } }); }
}

export const canvasToBlob = (canvas, type = 'image/jpeg', quality = 0.88) => new Promise((resolve, reject) => {
  canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Couldn’t save the picture'))), type, quality);
});

/** Free a canvas's pixels (Safari keeps big canvases alive otherwise) */
export function wipeCanvas(c) { if (c) { c.width = 1; c.height = 1; } }
