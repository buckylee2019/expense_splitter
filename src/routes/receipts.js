const express = require('express');
const Group = require('../models/Group');
const { authMiddleware } = require('../utils/auth');
const gcsService = require('../utils/gcs');
const {
  recognizeReceipt,
  recognizeReceipts,
  ReceiptRecognitionError,
  ITEM_LANGUAGES,
} = require('../services/receiptService');
const {
  MAX_RECEIPT_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_TOTAL_RECEIPT_BYTES,
  isValidReceiptKey,
  normalizeImageMimeType,
} = require('../utils/receiptUtils');

const router = express.Router();

// TODO(security): Replace this in-memory per-instance sliding window and
// concurrency cap with distributed rate limiting (e.g. Cloud Armor or Redis)
// across Cloud Run instances, and add malware scanning before persisting uploads.
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 30;
const RATE_LIMIT_MAX_TRACKED_KEYS = 2000;
const MAX_CONCURRENT_SCANS = 3;
const scanTimestampsByUser = new Map();
let activeScans = 0;

const scanRateLimit = (req, res, next) => {
  const key = req.user?.id || req.ip || 'anonymous';
  const now = Date.now();
  const recent = (scanTimestampsByUser.get(key) || []).filter(ts => now - ts < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    scanTimestampsByUser.set(key, recent);
    const retryAfterSec = Math.max(1, Math.ceil((RATE_LIMIT_WINDOW_MS - (now - recent[0])) / 1000));
    res.set('Retry-After', String(retryAfterSec));
    return res.status(429).json({ error: 'Too many receipt scans. Please wait a minute and try again.' });
  }
  recent.push(now);
  scanTimestampsByUser.delete(key);
  scanTimestampsByUser.set(key, recent);
  if (scanTimestampsByUser.size > RATE_LIMIT_MAX_TRACKED_KEYS) {
    for (const [entryKey, times] of scanTimestampsByUser.entries()) {
      if (times.every(ts => now - ts >= RATE_LIMIT_WINDOW_MS)) {
        scanTimestampsByUser.delete(entryKey);
      }
      if (scanTimestampsByUser.size <= RATE_LIMIT_MAX_TRACKED_KEYS) break;
    }
    while (scanTimestampsByUser.size > RATE_LIMIT_MAX_TRACKED_KEYS) {
      const oldestKey = scanTimestampsByUser.keys().next().value;
      scanTimestampsByUser.delete(oldestKey);
    }
  }
  return next();
};

// Keep peak memory bounded on the 512 MiB Cloud Run container by gating concurrent
// multi-image scans before parsing large JSON bodies or reading stored receipts.
const limitConcurrentScans = (req, res, next) => {
  if (activeScans >= MAX_CONCURRENT_SCANS) {
    res.set('Retry-After', '5');
    return res.status(503).json({ error: 'Receipt scanner is busy. Please try again in a few seconds.' });
  }
  activeScans += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeScans = Math.max(0, activeScans - 1);
  };
  res.on('finish', release);
  res.on('close', release);
  return next();
};

// Parse the 25MB JSON body ONLY after authentication, rate limiting, and concurrency checks.
const scanJsonParser = express.json({ limit: '25mb' });
const DATA_URL_PREFIX = /^data:image\/[a-z]+;base64,/i;

// Scan one or more receipt photos: recognize their line items together, then
// store any newly uploaded photos privately.
// Body: { groupId, image? | images? | entries?, itemLanguage? }
// - image: single base64 data URL (legacy single-photo format)
// - images: array of base64 data URLs, in order
// - entries: ordered array of { image } or { key } (for re-reading saved pages with new ones)
router.post('/scan', authMiddleware, scanRateLimit, limitConcurrentScans, scanJsonParser, async (req, res) => {
  try {
    const { groupId, image, images, entries, itemLanguage = 'original' } = req.body || {};

    let rawEntries;
    if (entries !== undefined) {
      if (!Array.isArray(entries)) {
        return res.status(400).json({ error: 'entries must be an array' });
      }
      rawEntries = entries;
    } else if (images !== undefined) {
      if (!Array.isArray(images)) {
        return res.status(400).json({ error: 'images must be an array' });
      }
      rawEntries = images.map(img => ({ image: img }));
    } else if (image !== undefined) {
      rawEntries = [{ image }];
    } else {
      rawEntries = [];
    }

    if (!groupId || typeof groupId !== 'string' || rawEntries.length === 0) {
      return res.status(400).json({ error: 'groupId and at least one image are required' });
    }
    if (rawEntries.length > MAX_RECEIPT_IMAGES) {
      return res.status(400).json({
        error: `At most ${MAX_RECEIPT_IMAGES} receipt images can be scanned at once`,
      });
    }
    if (!Object.prototype.hasOwnProperty.call(ITEM_LANGUAGES, itemLanguage)) {
      return res.status(400).json({ error: `Unsupported itemLanguage: ${itemLanguage}` });
    }

    const group = await Group.findByUserIdAndGroupId(req.user.id, groupId);
    if (!group) {
      return res.status(404).json({ error: 'Group not found or user not a member' });
    }

    const multiple = rawEntries.length > 1;
    const prefixError = (idx, msg) => (multiple ? `Image ${idx + 1}: ${msg}` : msg);
    const prepared = [];
    const seenKeys = new Set();
    let totalBytes = 0;

    for (let i = 0; i < rawEntries.length; i += 1) {
      const entry = rawEntries[i];
      if (!entry || typeof entry !== 'object') {
        return res.status(400).json({ error: prefixError(i, 'Invalid receipt entry') });
      }
      const hasImage = typeof entry.image === 'string' && entry.image.length > 0;
      const hasKey = typeof entry.key === 'string' && entry.key.length > 0;
      if (hasImage === hasKey) {
        return res.status(400).json({ error: prefixError(i, 'Each entry must include either image or key') });
      }

      if (hasImage) {
        const validation = gcsService.validateImage(entry.image, { checkMagicBytes: true });
        if (!validation.isValid) {
          return res.status(400).json({ error: prefixError(i, validation.error) });
        }
        const base64 = entry.image.replace(DATA_URL_PREFIX, '');
        const estimatedBytes = Number.isFinite(validation.sizeInBytes)
          ? validation.sizeInBytes
          : Buffer.byteLength(base64, 'base64');
        const mimeType = normalizeImageMimeType(validation.contentType) || 'image/jpeg';
        totalBytes += estimatedBytes;
        // Keep only base64 during recognition; decode each Buffer one at a time on upload
        // to avoid holding both representations in memory at once.
        prepared.push({ kind: 'new', base64, mimeType });
      } else {
        if (!isValidReceiptKey(entry.key, groupId)) {
          return res.status(400).json({ error: prefixError(i, 'Invalid receipt key') });
        }
        if (seenKeys.has(entry.key)) {
          return res.status(400).json({ error: prefixError(i, 'Duplicate receipt key') });
        }
        seenKeys.add(entry.key);
        const remainingBudget = MAX_TOTAL_RECEIPT_BYTES - totalBytes;
        const maxReadBytes = Math.min(MAX_IMAGE_BYTES, remainingBudget);
        let stored;
        try {
          stored = await gcsService.readReceiptBuffer(entry.key, maxReadBytes);
        } catch (readErr) {
          if (readErr.code === 'RECEIPT_TOO_LARGE' && maxReadBytes < MAX_IMAGE_BYTES) {
            return res.status(400).json({
              error: 'Receipt images are too large in total. Try fewer or smaller photos.',
            });
          }
          if (readErr.code === 'RECEIPT_TOO_LARGE' || readErr.code === 'INVALID_RECEIPT_IMAGE') {
            return res.status(400).json({ error: prefixError(i, readErr.message) });
          }
          if (readErr.code === 404 || readErr.code === 'ENOENT') {
            return res.status(404).json({ error: prefixError(i, 'Existing receipt photo not found') });
          }
          console.error('Failed to read existing receipt from GCS:', entry.key, readErr);
          throw readErr;
        }
        totalBytes += stored.buffer.length;
        prepared.push({
          kind: 'existing',
          key: entry.key,
          base64: stored.buffer.toString('base64'),
          mimeType: stored.contentType,
        });
      }

      if (totalBytes > MAX_TOTAL_RECEIPT_BYTES) {
        return res.status(400).json({
          error: 'Receipt images are too large in total. Try fewer or smaller photos.',
        });
      }
    }

    // Drop raw request references once validated so GC can reclaim them before encoding the Gemini body
    req.body = null;

    // Recognize first, so a failed scan doesn't leave orphaned photos behind
    const result = prepared.length === 1
      ? await recognizeReceipt(prepared[0].base64, prepared[0].mimeType, { itemLanguage })
      : await recognizeReceipts(
          prepared.map(({ base64, mimeType }) => ({ base64, mimeType })),
          { itemLanguage }
        );

    const scannedAt = new Date().toISOString();
    const uploadedKeys = [];
    const receipts = [];
    try {
      for (const item of prepared) {
        if (item.kind === 'new') {
          const buffer = Buffer.from(item.base64, 'base64');
          item.base64 = null;
          const key = await gcsService.uploadReceipt(buffer, groupId, item.mimeType);
          uploadedKeys.push(key);
          receipts.push({ key, merchant: result.merchant, model: result.model, scannedAt });
        } else {
          item.base64 = null;
          receipts.push({ key: item.key, merchant: result.merchant, model: result.model, scannedAt });
        }
      }
    } catch (uploadErr) {
      if (uploadedKeys.length > 0 && typeof gcsService.deleteReceipt === 'function') {
        await Promise.allSettled(uploadedKeys.map(key => gcsService.deleteReceipt(key)));
      }
      throw uploadErr;
    }

    res.json({
      ...result,
      receipt: receipts[0] || null,
      receipts,
    });
  } catch (error) {
    if (error instanceof ReceiptRecognitionError) {
      const status = error.code === 'NO_ITEMS' ? 422 : 502;
      return res.status(status).json({ error: error.message, code: error.code });
    }
    console.error('Receipt scan failed:', error);
    res.status(500).json({ error: 'Receipt scan failed' });
  }
});

module.exports = router;
module.exports._resetRateLimit = () => {
  scanTimestampsByUser.clear();
  activeScans = 0;
};
