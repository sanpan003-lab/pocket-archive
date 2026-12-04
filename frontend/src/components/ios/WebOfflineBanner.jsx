import { useSyncExternalStore } from 'react';
import { WifiOff } from 'lucide-react';
import { getOffline, subscribeOffline } from '../../lib/webCache';

/** Web / home-screen app with no connection: the notes shown are the last synced copy, read-only (2.15.0) */
export default function WebOfflineBanner() {
  const at = useSyncExternalStore(subscribeOffline, getOffline, () => null);
  if (!at) return null;
  const when = new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <div className="mx-3 mt-2 text-xs flex items-center gap-1.5 rounded-xl bg-amber-500/10 text-amber-800 dark:text-amber-200 px-3 py-2" role="status" data-web-offline="">
      <WifiOff size={13} className="shrink-0" /> Offline — showing your notes as of {when}. Read-only until you’re back online.
    </div>
  );
}
