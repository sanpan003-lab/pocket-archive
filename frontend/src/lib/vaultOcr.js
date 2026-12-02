// Suggestions from on-device text recognition (ML Kit, bundled model; nothing leaves the phone). The user
// ALWAYS confirms before anything is saved. Pure parsing here; the recognizer is native (native/vault.js).
const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const NOT_NAMES = /\b(UNITED|STATES|AMERICA|PASSPORT|DRIVER|LICENSE|LICENCE|IDENTIFICATION|CARD|INSURANCE|HEALTH|MEMBER|GROUP|PLAN|DEPARTMENT|MOTOR|VEHICLES|SOCIAL|SECURITY|CERTIFICATE|BIRTH|REGISTRATION|STATE|OF|THE|SEX|DOB|EXP|ISS|CLASS|HGT|WGT|EYES|HAIR|ENDORSEMENTS|RESTRICTIONS|NAME|SURNAME|GIVEN|NAMES|NATIONALITY|AUTHORITY|TYPE|CODE|PLACE)\b/;

const pad = n => String(n).padStart(2, '0');
const iso = (y, m, d) => (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${pad(m)}-${pad(d)}` : null);

export function findDates(text) {
  const out = [];
  for (const m of text.matchAll(/\b(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{4})\b/g)) { const d = iso(+m[3], +m[1], +m[2]); if (d) out.push(d); } // US: month first
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) { const d = iso(+m[1], +m[2], +m[3]); if (d) out.push(d); }
  for (const m of text.matchAll(/\b(\d{1,2})\s?([A-Za-z]{3})[A-Za-z]*\s?(\d{4})\b/g)) { const mo = MONTHS[m[2].toUpperCase()]; if (mo) { const d = iso(+m[3], mo, +m[1]); if (d) out.push(d); } }
  return [...new Set(out)].sort();
}

/** { holder, number, issuedOn, expiresOn } guesses from the recognised text ('' / null when unsure) */
export function parseOcr(text, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const src = String(text || '');
  const lines = src.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const dates = findDates(src);
  const future = dates.filter(d => d > today);
  const past = dates.filter(d => d <= today);
  const expiresOn = future.length ? future[future.length - 1] : null;
  const issuedOn = past.length ? past[past.length - 1] : null; // the most recent past date is the issue date; birth dates are older
  // number: a labelled token, else a token with several digits that isn't a date
  let number = '';
  const labelled = src.match(/(?:\bNO\.?|NUMBER|\bDL|\bID|LIC(?:ENSE)?|MEMBER ID|POLICY|PASSPORT NO)[ \t]*[:#]?[ \t]*([A-Z0-9][A-Z0-9 -]{5,18})/i);
  if (labelled) number = labelled[1].replace(/\s+$/, '');
  if (!number) {
    const tokens = [...src.matchAll(/\b[A-Z]{0,3}\d[A-Z0-9]{5,13}\b/g)].map(m => m[0]).filter(t => (t.match(/\d/g) || []).length >= 5 && !/^\d{8}$/.test(t));
    number = tokens[0] || '';
  }
  // holder: the first all-caps line with 2–4 words, no digits, and not a form heading
  let holder = '';
  for (const l of lines) {
    if (/\d/.test(l) || NOT_NAMES.test(l.toUpperCase())) continue;
    const words = l.split(/\s+/);
    if (words.length >= 2 && words.length <= 4 && l === l.toUpperCase() && /^[A-Z' -]+$/.test(l)) { holder = words.map(w => w[0] + w.slice(1).toLowerCase()).join(' '); break; }
  }
  return { holder, number, issuedOn, expiresOn };
}
