import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { vaultAdminStatus } from '../../lib/api';

/**
 * Admin only: the server found Vault data but NOT its master key (vault.key). It refuses to make a new key (that would
 * make every document unreadable for good) and turns the Vault off until the key is restored from the backup.
 */
export default function VaultKeyAlert() {
  const { isAdmin } = useApp();
  const [s, setS] = useState(null);
  useEffect(() => { if (isAdmin) vaultAdminStatus().then(setS).catch(() => {}); }, [isAdmin]);
  if (!isAdmin || !s?.blocked) return null;
  return (
    <div className="rounded-2xl border border-red-400/50 bg-red-500/10 p-4 mb-4 flex gap-3" role="alert" data-vault-key-alert="">
      <AlertTriangle size={20} className="text-red-500 shrink-0 mt-0.5" />
      <div className="text-sm text-navy-900 dark:text-white">
        <p className="font-bold">The Vault is off: its encryption key is missing</p>
        <p className="mt-1">The server found Vault data but not <code>vault.key</code>, and it will not create a new key (that would make everything unreadable). Copy <code>vault.key</code> from your backup (H:\My Drive\Keys\PocketArchive\) back into the server’s config folder, then restart the server. Nothing was deleted.</p>
      </div>
    </div>
  );
}
