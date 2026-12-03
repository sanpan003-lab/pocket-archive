// Expiry reminders for Vault documents. Pure: no imports from the app, so it can be tested with node alone.
// The notification text is "<Doc type> for <person> expires on <date>" — it never contains a document number.
import { typeOf } from './vaultTypes.js';

const DAY = 24 * 3600 * 1000;
const fmtDate = iso => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** "Passport for Minal expires on Mar 3, 2031" */
export function expiryText(doc, personName) {
  return `${typeOf(doc.type).label} for ${personName || 'you'} expires on ${fmtDate(doc.expiresOn)}`;
}

/** Days before expiry: the document's own list, else the type's default (passport 6 months + 1 month, the rest 60 + 14 days) */
export const reminderDays = doc => (doc.reminders?.days?.length ? doc.reminders.days : typeOf(doc.type).days);

/**
 * The alerts to schedule: [{ id, dueAt (ms, 9:00 local), title, text, days }] — future ones only.
 * Ids start with "vault-" so the whole set can be replaced at once.
 */
export function reminderPlan(doc, personName, now = Date.now()) {
  if (!doc?.expiresOn || doc.reminders?.enabled === false) return [];
  const expiry = new Date(`${doc.expiresOn}T09:00:00`).getTime();
  if (!Number.isFinite(expiry)) return [];
  const out = [];
  for (const days of reminderDays(doc)) {
    const dueAt = expiry - days * DAY;
    if (dueAt <= now) continue;
    out.push({ id: `vault-${doc.id}-${days}`, dueAt, days, title: expiryText(doc, personName), text: 'Open the Vault to renew it' });
  }
  // already inside the window and not yet expired: one reminder right away (a minute from now)
  if (!out.length && expiry > now && reminderDays(doc).some(d => expiry - d * DAY <= now)) {
    out.push({ id: `vault-${doc.id}-now`, dueAt: now + 60_000, days: 0, title: expiryText(doc, personName), text: 'Open the Vault to renew it' });
  }
  return out;
}
