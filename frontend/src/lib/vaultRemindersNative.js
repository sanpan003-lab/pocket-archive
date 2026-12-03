import { isNative } from './platform';
import { QuickRecorder } from '../native/quickRecorder';
import { reminderPlan } from './vaultReminders';

/** Re-plan every Vault expiry alert on this phone (local alarms: work offline, survive reboots). Called after each unlock. */
export async function syncVaultReminders(docs, people) {
  if (!isNative) return;
  try {
    await QuickRecorder.cancelReminders({ prefix: 'vault-' });
    const name = id => people.find(p => p.id === id)?.name || '';
    for (const doc of docs) {
      for (const r of reminderPlan(doc, name(doc.personId))) {
        await QuickRecorder.scheduleReminder({ id: r.id, title: r.title, text: r.text, dueAt: r.dueAt, kind: 'vault' });
      }
    }
  } catch { /* alerts are best effort; the next unlock plans them again */ }
}
