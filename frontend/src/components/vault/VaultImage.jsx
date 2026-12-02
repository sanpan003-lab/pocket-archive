import { FileText, Loader2 } from 'lucide-react';
import { useVaultImage } from './useVaultImage';

/** One Vault picture (or a PDF placeholder). Pictures can't be dragged or long-press saved. */
export default function VaultImage({ file, ownerId, offline, className = '', fit = 'cover', alt = '' }) {
  const { url, error, mime } = useVaultImage(file, ownerId, { offline });
  if (error) return <div className={`flex items-center justify-center text-xs text-navy-500 dark:text-white/50 bg-navy-50 dark:bg-white/5 ${className}`}>{error}</div>;
  if (!url) return <div className={`flex items-center justify-center bg-navy-50 dark:bg-white/5 ${className}`}><Loader2 size={18} className="animate-spin text-navy-400" /></div>;
  if (mime === 'application/pdf') return <div className={`flex flex-col items-center justify-center gap-1 bg-navy-50 dark:bg-white/5 text-navy-600 dark:text-white/70 ${className}`}><FileText size={28} /><span className="text-xs">PDF</span></div>;
  return <img src={url} alt={alt} draggable={false} onContextMenu={e => e.preventDefault()} className={className} style={{ objectFit: fit, WebkitTouchCallout: 'none', userSelect: 'none' }} />;
}
