const { Readable } = require('stream');
const request = require('supertest');

const mockFile = jest.fn();
jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => ({
    bucket: jest.fn(() => ({ file: mockFile })),
  })),
}));
jest.mock('../src/config/firestore', () => ({ db: {} }));

const gcs = require('../src/utils/gcs');
const Expense = require('../src/models/Expense');
const realApp = require('../src/app');
const {
  MAX_RECEIPT_IMAGES,
  isValidReceiptKey,
  cleanReceipt,
  cleanReceipts,
  getExpenseReceipts,
  detectImageMimeFromBuffer,
} = require('../src/utils/receiptUtils');

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const GIF_BYTES = Buffer.from('GIF89a\x01\x00');
const WEBP_BYTES = Buffer.from('RIFF\x00\x00\x00\x00WEBP');

describe('receiptUtils and gcs magic-byte validation', () => {
  test('detects valid JPEG, PNG, GIF, and WebP magic bytes', () => {
    expect(detectImageMimeFromBuffer(JPEG_BYTES)).toBe('image/jpeg');
    expect(detectImageMimeFromBuffer(PNG_BYTES)).toBe('image/png');
    expect(detectImageMimeFromBuffer(GIF_BYTES)).toBe('image/gif');
    expect(detectImageMimeFromBuffer(WEBP_BYTES)).toBe('image/webp');
    expect(detectImageMimeFromBuffer(Buffer.from('<svg></svg>'))).toBeNull();
    expect(detectImageMimeFromBuffer(Buffer.from('hello'))).toBeNull();
  });

  test('validateImage with checkMagicBytes accepts real images and rejects spoofed/mismatched payloads', () => {
    expect(gcs.validateImage(`data:image/jpeg;base64,${JPEG_BYTES.toString('base64')}`, { checkMagicBytes: true }))
      .toMatchObject({ isValid: true, contentType: 'image/jpeg' });
    expect(gcs.validateImage(`data:image/jpg;base64,${JPEG_BYTES.toString('base64')}`, { checkMagicBytes: true }))
      .toMatchObject({ isValid: true, contentType: 'image/jpeg' });
    expect(gcs.validateImage(`data:image/png;base64,${PNG_BYTES.toString('base64')}`, { checkMagicBytes: true }))
      .toMatchObject({ isValid: true, contentType: 'image/png' });

    // Spoofed SVG/text claiming to be JPEG
    expect(gcs.validateImage(`data:image/jpeg;base64,${Buffer.from('<svg/>').toString('base64')}`, { checkMagicBytes: true }).isValid)
      .toBe(false);
    // Declared JPEG but actually PNG bytes
    expect(gcs.validateImage(`data:image/jpeg;base64,${PNG_BYTES.toString('base64')}`, { checkMagicBytes: true }).isValid)
      .toBe(false);
    // SVG MIME
    expect(gcs.validateImage(`data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`, { checkMagicBytes: true }).isValid)
      .toBe(false);
    // Non-string / empty / invalid base64 length
    expect(gcs.validateImage(null, { checkMagicBytes: true }).isValid).toBe(false);
    expect(gcs.validateImage('data:image/jpeg;base64,', { checkMagicBytes: true }).isValid).toBe(false);
    expect(gcs.validateImage('data:image/jpeg;base64,abc', { checkMagicBytes: true }).isValid).toBe(false);
  });

  test('isValidReceiptKey rejects path traversal, single-dot, and cross-group keys', () => {
    expect(isValidReceiptKey('receipts/g1/170000-abcdef.jpg', 'g1')).toBe(true);
    expect(isValidReceiptKey('receipts/g2/170000-abcdef.jpg', 'g1')).toBe(false);
    expect(isValidReceiptKey('receipts/g1/../g2/170000-abcdef.jpg', 'g1')).toBe(false);
    expect(isValidReceiptKey('receipts/g1/sub/file.jpg', 'g1')).toBe(false);
    expect(isValidReceiptKey('receipts/g1/..', 'g1')).toBe(false);
    expect(isValidReceiptKey('receipts/g1/.', 'g1')).toBe(false);
    expect(isValidReceiptKey('receipts/./a.jpg', '.')).toBe(false);
    expect(isValidReceiptKey('receipts/g1/a.jpg', 'g1/../g2')).toBe(false);
    expect(isValidReceiptKey('', 'g1')).toBe(false);
  });

  test('cleanReceipt bounds scannedAt and replaces invalid dates', () => {
    const valid = cleanReceipt({ key: 'receipts/g1/1.jpg', scannedAt: '2026-12-22T00:00:00.000Z' }, 'g1');
    expect(valid.scannedAt).toBe('2026-12-22T00:00:00.000Z');
    const huge = cleanReceipt({ key: 'receipts/g1/1.jpg', scannedAt: 'x'.repeat(5000) }, 'g1');
    expect(huge.scannedAt.length).toBeLessThanOrEqual(64);
    expect(Number.isNaN(Date.parse(huge.scannedAt))).toBe(false);
  });

  test('readReceiptBuffer enforces declared size, streaming ceiling, and stored magic bytes', async () => {
    mockFile.mockReset();
    mockFile.mockReturnValueOnce({
      getMetadata: async () => [{ size: '500', contentType: 'image/jpeg' }],
      createReadStream: jest.fn(),
    });
    await expect(gcs.readReceiptBuffer('receipts/g1/1.jpg', 100)).rejects.toMatchObject({ code: 'RECEIPT_TOO_LARGE' });

    const bigStream = Readable.from([JPEG_BYTES, Buffer.alloc(100)]);
    const destroySpy = jest.spyOn(bigStream, 'destroy');
    mockFile.mockReturnValueOnce({
      getMetadata: async () => [{ size: '10', contentType: 'image/jpeg' }],
      createReadStream: () => bigStream,
    });
    await expect(gcs.readReceiptBuffer('receipts/g1/2.jpg', 20)).rejects.toMatchObject({ code: 'RECEIPT_TOO_LARGE' });
    expect(destroySpy).toHaveBeenCalled();

    mockFile.mockReturnValueOnce({
      getMetadata: async () => [{ size: '11', contentType: 'image/jpeg' }],
      createReadStream: () => Readable.from([Buffer.from('<svg></svg>')]),
    });
    await expect(gcs.readReceiptBuffer('receipts/g1/3.jpg', 100)).rejects.toMatchObject({ code: 'INVALID_RECEIPT_IMAGE' });
  });

  test('app.js authenticates /api/receipts/scan before parsing body and formats 413 per route', async () => {
    // Unauthenticated invalid/oversized JSON should get 401 rather than 400/413
    const unauth = await request(realApp)
      .post('/api/receipts/scan')
      .set('Content-Type', 'application/json')
      .send('{not-valid-json');
    expect(unauth.status).toBe(401);

    // Non-receipt route exceeding 10MB gets generic 413 (not receipt-specific wording)
    const bigBody = JSON.stringify({ data: 'a'.repeat(11 * 1024 * 1024) });
    const tooBig = await request(realApp)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send(bigBody);
    expect(tooBig.status).toBe(413);
    expect(tooBig.body.error).toBe('Request payload is too large.');
  });

  test('cleanReceipts deduplicates and caps at MAX_RECEIPT_IMAGES', () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ key: `receipts/g1/${i}.jpg` }));
    many.unshift({ key: 'receipts/g1/0.jpg' });
    const cleaned = cleanReceipts(many, 'g1');
    expect(cleaned).toHaveLength(MAX_RECEIPT_IMAGES);
    expect(new Set(cleaned.map(r => r.key)).size).toBe(MAX_RECEIPT_IMAGES);
  });

  test('Expense model keeps receipt and receipts synchronized for legacy and new records', () => {
    const legacy = new Expense({ receipt: { key: 'receipts/g1/old.jpg' } });
    expect(legacy.receipts).toEqual([{ key: 'receipts/g1/old.jpg' }]);
    expect(legacy.receipt).toEqual({ key: 'receipts/g1/old.jpg' });

    const multi = new Expense({ receipts: [{ key: 'receipts/g1/1.jpg' }, { key: 'receipts/g1/2.jpg' }] });
    expect(multi.receipts).toHaveLength(2);
    expect(multi.receipt).toEqual({ key: 'receipts/g1/1.jpg' });

    const cleared = new Expense({ receipts: [], receipt: { key: 'receipts/g1/stale.jpg' } });
    expect(cleared.receipts).toEqual([]);
    expect(cleared.receipt).toBeNull();
    expect(getExpenseReceipts(null)).toEqual([]);
  });
});
