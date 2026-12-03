import { useEffect, useState } from 'react';
import { vaultFileBlob } from '../../lib/api';
import { cachedFile, isOfflineError } from '../../lib/vaultOffline';
import { isNative } from '../../lib/platform';

/**
 * A Vault picture as a blob: URL, in memory only. Online it comes from the server (decrypted there, over TLS, with the
 * unlock token); offline — or when the server can't be reached — from the phone's encrypted database. Nothing is
 * written to disk, the gallery or the cache folder. The URL is revoked when the picture goes away.
 */
export function useVaultImage(file, ownerId, { offline = false } = {}) {
  const [state, setState] = useState({ url: null, error: null, mime: null });
  const id = file?.id;

  useEffect(() => {
    if (!id) return undefined;
    let alive = true;
    let url = null;
    const show = blob => { if (!alive) return; url = URL.createObjectURL(blob); setState({ url, error: null, mime: blob.type }); };
    (async () => {
      try {
        if (offline && isNative) { const b = await cachedFile(id); if (b) return show(b); throw new Error('Not saved on this phone yet'); }
        show(await vaultFileBlob(id, ownerId));
      } catch (err) {
        if (isNative && isOfflineError(err)) { const b = await cachedFile(id).catch(() => null); if (b) return show(b); }
        if (alive) setState({ url: null, error: err?.response?.status === 423 ? 'Locked' : (err?.message || 'Couldn’t load'), mime: null });
      }
    })();
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [id, ownerId, offline]);

  return id ? state : { url: null, error: null, mime: null };
}
