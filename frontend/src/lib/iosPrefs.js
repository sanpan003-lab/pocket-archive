// Per-device iPhone / web-app preferences (2.15.0). localStorage only; every read is guarded.
const get = k => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

/** iPhone / iPad (an iPad that asks for the desktop site says "Macintosh" but has a touch screen) */
export const isIosUa = (ua = '', touchPoints = 0) => /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);

export const FACEID_DONE = 'pa_faceid_done';     // this device has its passkey
export const FACEID_SNOOZE = 'pa_faceid_snooze'; // "Not now" until…
export const rememberFaceId = () => set(FACEID_DONE, '1');
export const hasFaceId = () => get(FACEID_DONE) === '1';
export const snoozedUntil = () => Number(get(FACEID_SNOOZE) || 0);
export const snoozeFaceId = ms => set(FACEID_SNOOZE, String(Date.now() + ms));

export const WEBLOCK_KEY = 'pa_webAppLock';
export const webLockOn = () => get(WEBLOCK_KEY) === '1';
export const setWebLock = on => { set(WEBLOCK_KEY, on ? '1' : '0'); window.dispatchEvent(new Event('pa:weblock')); };
