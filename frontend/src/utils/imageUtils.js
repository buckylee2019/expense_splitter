export const MAX_RECEIPT_IMAGES = 10;
export const MAX_RAW_RECEIPT_BYTES = 25 * 1024 * 1024; // 25MB per raw file before compression

// Downscale a photo in the browser before upload. Receipts need more detail
// than avatars for text recognition, hence the larger default.
export const compressImage = (file, maxDimension = 1600, quality = 0.85) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (!img.width || !img.height) {
        reject(new Error('Could not read this image. Please try a JPG, PNG, or WebP photo.'));
        return;
      }
      const canvas = document.createElement('canvas');
      try {
        const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Could not process this image'));
          return;
        }
        // Fill with white so transparent PNG screenshots don't turn black in JPEG
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch {
        reject(new Error('Could not process this image. Please try a smaller photo.'));
      } finally {
        // Release canvas backing store immediately (important for multi-photo batches on iOS Safari)
        canvas.width = 0;
        canvas.height = 0;
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read this image. Please try a JPG, PNG, or WebP photo.'));
    };
    img.src = url;
  });

// Slightly tighten dimensions/quality for larger multi-receipt batches so the
// combined JSON upload stays fast on mobile and well below the API size limit.
export const compressReceiptImage = (file, batchCount = 1) => {
  if (batchCount <= 3) return compressImage(file, 1600, 0.85);
  if (batchCount <= 6) return compressImage(file, 1400, 0.8);
  return compressImage(file, 1200, 0.78);
};

// Normalize legacy single `receipt` and multi-receipt `receipts` fields.
export const getExpenseReceipts = (expense) => {
  if (!expense || typeof expense !== 'object') return [];
  const raw = Array.isArray(expense.receipts)
    ? expense.receipts
    : (expense.receipt ? [expense.receipt] : []);
  const seen = new Set();
  const result = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || typeof entry.key !== 'string' || !entry.key) continue;
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    result.push(entry);
  }
  return result;
};

export const receiptPhotoEndpoint = (expenseId, index, totalCount) =>
  (totalCount === 1 && index === 0
    ? `/api/expenses/${expenseId}/receipt`
    : `/api/expenses/${expenseId}/receipts/${index}`);
