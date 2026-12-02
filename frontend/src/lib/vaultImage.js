// Picture helpers for the Vault editor (in memory only: nothing here touches storage).

/** A big photo → a JPEG no larger than [max] px (cards don't need more, and uploads stay small). PDFs and small images pass through. */
export async function downscaleImage(blob, max = 2400, quality = 0.85) {
  if (!/^image\/(jpeg|png|webp)$/.test(blob.type) || blob.size < 1_500_000) return blob;
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const out = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    return out && out.size < blob.size ? out : blob;
  } catch { return blob; }
}

export const base64ToBlob = (b64, mime = 'image/jpeg') => {
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return new Blob([bytes], { type: mime });
};

export const blobToBase64 = blob => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
  fr.onerror = () => reject(fr.error);
  fr.readAsDataURL(blob);
});
