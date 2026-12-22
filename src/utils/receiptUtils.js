const MAX_RECEIPT_IMAGES = 10;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB per image
const MAX_TOTAL_RECEIPT_BYTES = 18 * 1024 * 1024; // 18MB decoded (~24MB base64) per scan

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'];
const SAFE_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const IMAGE_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

const normalizeImageMimeType = (contentType) => {
  if (typeof contentType !== 'string') return null;
  const lower = contentType.trim().toLowerCase();
  const normalized = lower === 'image/jpg' ? 'image/jpeg' : lower;
  return SAFE_IMAGE_MIME_TYPES.has(normalized) ? normalized : null;
};

// Inspect leading magic bytes so spoofed MIME headers cannot pass as images.
const detectImageMimeFromBuffer = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 3) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buffer.length >= 6) {
    const header = buffer.subarray(0, 6).toString('ascii');
    if (header === 'GIF87a' || header === 'GIF89a') {
      return 'image/gif';
    }
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
};

// A receipt key must point directly inside this group's receipts prefix with no path traversal.
const isValidReceiptKey = (key, groupId) => {
  if (typeof key !== 'string' || typeof groupId !== 'string' || !groupId || groupId === '.') return false;
  if (groupId.includes('/') || groupId.includes('\\') || groupId.includes('..')) return false;
  const prefix = `receipts/${groupId}/`;
  if (!key.startsWith(prefix)) return false;
  const filename = key.slice(prefix.length);
  return filename !== '.' && /^[A-Za-z0-9._-]+$/.test(filename) && !filename.includes('..');
};

const cleanReceipt = (receipt, groupId) => {
  if (!receipt || typeof receipt !== 'object' || !isValidReceiptKey(receipt.key, groupId)) {
    return null;
  }
  const rawScannedAt = typeof receipt.scannedAt === 'string' ? receipt.scannedAt.trim().slice(0, 64) : '';
  const scannedAt = rawScannedAt && !Number.isNaN(Date.parse(rawScannedAt))
    ? rawScannedAt
    : new Date().toISOString();
  return {
    key: receipt.key,
    merchant: receipt.merchant ? String(receipt.merchant).slice(0, 100) : null,
    model: receipt.model ? String(receipt.model).slice(0, 50) : null,
    scannedAt,
  };
};

const cleanReceipts = (receipts, groupId) => {
  if (!Array.isArray(receipts)) return [];
  const seen = new Set();
  const cleaned = [];
  for (const entry of receipts) {
    const item = cleanReceipt(entry, groupId);
    if (!item || seen.has(item.key)) continue;
    seen.add(item.key);
    cleaned.push(item);
    if (cleaned.length >= MAX_RECEIPT_IMAGES) break;
  }
  return cleaned;
};

// Normalize legacy single `receipt` documents and multi-receipt `receipts` arrays.
const getExpenseReceipts = (expense) => {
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

module.exports = {
  MAX_RECEIPT_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_TOTAL_RECEIPT_BYTES,
  ALLOWED_IMAGE_TYPES,
  SAFE_IMAGE_MIME_TYPES,
  IMAGE_EXTENSIONS,
  normalizeImageMimeType,
  detectImageMimeFromBuffer,
  isValidReceiptKey,
  cleanReceipt,
  cleanReceipts,
  getExpenseReceipts,
};
