// node --test src/lib/vault.test.mjs  (the pure parts of the Vault web layer)
import test from 'node:test';
import assert from 'node:assert/strict';
import { expiryText, reminderPlan, reminderDays } from './vaultReminders.js';
import { maskNumber, typeOf, TYPES } from './vaultTypes.js';
import { parseOcr, findDates } from './vaultOcr.js';

const doc = (over = {}) => ({ id: 'd_1', type: 'passport', number: 'P87654321', holder: 'Test Person', expiresOn: '2031-05-04', reminders: { enabled: true, days: null }, ...over });

test('notification text is "<Doc type> for <person> expires on <date>" and never shows a number', () => {
  for (const type of TYPES.map(t => t.id)) {
    const d = doc({ type, number: 'ZZ-123456-SECRET', holder: 'Holder Name', title: 'Secret title 99887766' });
    const text = expiryText(d, 'Minal');
    assert.match(text, /^[A-Za-z’' ]+ for Minal expires on [A-Z][a-z]{2} \d{1,2}, \d{4}$/);
    for (const secret of ['123456', 'SECRET', '99887766', 'Holder']) assert.ok(!text.includes(secret), `${type}: "${text}" leaks ${secret}`);
  }
  const now = new Date('2026-01-01T00:00:00').getTime();
  for (const r of reminderPlan(doc(), 'Minal', now)) {
    assert.ok(!/P87654321|87654321/.test(r.title + r.text));
    assert.ok(r.id.startsWith('vault-'));
  }
});

test('defaults: passports 6 months + 1 month, the rest 60 + 14 days; editable per document', () => {
  assert.deepEqual(reminderDays(doc()), [180, 30]);
  assert.deepEqual(reminderDays(doc({ type: 'drivers_license' })), [60, 14]);
  assert.deepEqual(reminderDays(doc({ type: 'state_id' })), [60, 14]);
  assert.deepEqual(reminderDays(doc({ reminders: { enabled: true, days: [90, 7] } })), [90, 7]);
  const now = new Date('2026-01-01T00:00:00').getTime();
  const plan = reminderPlan(doc(), 'Me', now);
  assert.equal(plan.length, 2);
  assert.ok(plan[0].dueAt < plan[1].dueAt);
  assert.equal(new Date(plan[1].dueAt).getHours(), 9);
});

test('no alerts when off, without an expiry date, or already expired; one right away inside the window', () => {
  const now = new Date('2031-04-20T12:00:00').getTime();
  assert.deepEqual(reminderPlan(doc({ reminders: { enabled: false } }), 'Me', now), []);
  assert.deepEqual(reminderPlan(doc({ expiresOn: null }), 'Me', now), []);
  assert.deepEqual(reminderPlan(doc({ expiresOn: '2031-04-01' }), 'Me', now), []);
  const inside = reminderPlan(doc(), 'Me', now); // 2031-05-04 is 14 days away: both windows are open
  assert.equal(inside.length, 1);
  assert.equal(inside[0].id, 'vault-d_1-now');
});

test('numbers are masked until shown', () => {
  assert.equal(maskNumber('P87654321'), '•••• 4321');
  assert.equal(maskNumber('1234 5678 9012'), '•••• 9012');
  assert.equal(maskNumber(''), '');
  assert.equal(typeOf('nope').id, 'other');
});

test('OCR suggestions: dates, number, holder (the user confirms before saving)', () => {
  const text = 'DRIVER LICENSE\nDL D123-4567-8901\nJOHN Q SAMPLE\nDOB 04/12/1985\nISS 03/02/2022\nEXP 03/02/2030';
  const r = parseOcr(text, { today: '2026-12-02' });
  assert.equal(r.expiresOn, '2030-03-02');
  assert.equal(r.issuedOn, '2022-03-02');
  assert.match(r.number, /^D123-4567-8901/);
  assert.equal(r.holder, 'John Q Sample');
  assert.deepEqual(findDates('Exp 14 MAR 2031 and 2029-01-05'), ['2029-01-05', '2031-03-14']);
  assert.deepEqual(parseOcr('hello world', { today: '2026-12-02' }), { holder: '', number: '', issuedOn: null, expiresOn: null });
});
