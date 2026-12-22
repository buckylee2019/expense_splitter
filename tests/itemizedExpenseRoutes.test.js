// Route tests for itemized expenses and receipt scanning. Firestore, GCS, auth
// and Gemini are mocked, so only the route logic is exercised.
const express = require('express');
const request = require('supertest');

const { Readable } = require('stream');

jest.mock('../src/config/firestore', () => ({ db: {} }));
jest.mock('../src/utils/auth', () => ({
  authMiddleware: (req, res, next) => { req.user = { id: 'amy' }; next(); },
}));
jest.mock('../src/models/Group');
jest.mock('../src/models/Expense');
jest.mock('../src/models/User');
jest.mock('../src/utils/gcs', () => ({
  validateImage: jest.fn(),
  uploadReceipt: jest.fn(),
  openReceipt: jest.fn(),
  readReceiptBuffer: jest.fn(),
  deleteReceipt: jest.fn(),
}));
jest.mock('../src/services/receiptService', () => {
  class ReceiptRecognitionError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  return {
    recognizeReceipt: jest.fn(),
    recognizeReceipts: jest.fn(),
    ReceiptRecognitionError,
    ITEM_LANGUAGES: { original: null, 'zh-TW': 'zh', en: 'en' },
  };
});

const Group = require('../src/models/Group');
const Expense = require('../src/models/Expense');
const User = require('../src/models/User');
const gcs = require('../src/utils/gcs');
const { recognizeReceipt, recognizeReceipts, ReceiptRecognitionError } = require('../src/services/receiptService');
const receiptsRouter = require('../src/routes/receipts');

const app = express();
app.use(express.json({ limit: '25mb' }));
app.use('/api/expenses', require('../src/routes/expenses'));
app.use('/api/receipts', receiptsRouter);

const group = { id: 'g1', members: [{ user: 'amy' }, { user: 'ben' }, { user: 'cindy' }] };
const items = [
  { name: '炒飯', quantity: 1, amount: 300, assignees: ['amy'] },
  { name: '啤酒', quantity: 3, amount: 700, assignees: ['ben'] },
];
const baseBody = {
  description: '好味小館', amount: 1100, currency: 'TWD', category: 'food', groupId: 'g1',
  paidBy: 'amy', splitType: 'itemized', items,
  adjustments: [{ type: 'service_charge', label: '服務費 10%', amount: 100 }],
  splits: [{ userId: 'amy', amount: 1100 }], // client splits must be ignored
};

beforeEach(() => {
  jest.clearAllMocks();
  receiptsRouter._resetRateLimit();
  Group.findByUserIdAndGroupId.mockImplementation(async (userId, groupId) => (groupId === 'g1' ? group : null));
  Expense.create.mockImplementation(async (data) => ({ id: 'e1', ...data }));
  Expense.update.mockImplementation(async (id, data) => ({ id, ...data }));
  User.findByIds.mockResolvedValue(new Map());
});

const byUser = (splits) => Object.fromEntries(splits.map(s => [s.userId, s.amount]));

describe('POST /api/expenses (itemized)', () => {
  test('derives splits from items, sharing the service charge pro rata', async () => {
    const res = await request(app).post('/api/expenses').send({
      ...baseBody, receipt: { key: 'receipts/g1/123-abc.jpg', merchant: '好味小館', model: 'gemini-3.8-flash' },
    });
    expect(res.status).toBe(201);
    const saved = Expense.create.mock.calls[0][0];
    expect(byUser(saved.splits)).toEqual({ amy: 330, ben: 770 });
    expect(saved.items).toHaveLength(2);
    expect(saved.adjustments[0].amount).toBe(100);
    expect(saved.receipt.key).toBe('receipts/g1/123-abc.jpg');
  });

  test('rejects an item assigned to someone outside the group', async () => {
    const res = await request(app).post('/api/expenses').send({
      ...baseBody, items: [{ ...items[0], assignees: ['mallory'] }, items[1]],
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('NOT_A_MEMBER');
    expect(Expense.create).not.toHaveBeenCalled();
  });

  test('rejects items that do not add up to the amount', async () => {
    const res = await request(app).post('/api/expenses').send({ ...baseBody, amount: 1200 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('TOTAL_MISMATCH');
  });

  test('drops a receipt key that belongs to another group', async () => {
    const res = await request(app).post('/api/expenses').send({
      ...baseBody, receipt: { key: 'receipts/other-group/1.jpg' },
    });
    expect(res.status).toBe(201);
    expect(Expense.create.mock.calls[0][0].receipt).toBeNull();
  });

  test('non-itemized expenses are unchanged', async () => {
    const res = await request(app).post('/api/expenses').send({
      ...baseBody, splitType: 'equal', items: undefined, adjustments: undefined,
      splits: [{ userId: 'amy', amount: 550 }, { userId: 'ben', amount: 550 }],
    });
    expect(res.status).toBe(201);
    const saved = Expense.create.mock.calls[0][0];
    expect(byUser(saved.splits)).toEqual({ amy: 550, ben: 550 });
    expect(saved.items).toEqual([]);
  });
});

describe('PUT /api/expenses/:id', () => {
  const existing = {
    id: 'e1', group: 'g1', amount: 1100, currency: 'TWD', splitType: 'itemized',
    items, adjustments: baseBody.adjustments, receipt: { key: 'receipts/g1/123-abc.jpg' },
    splits: [{ userId: 'amy', amount: 330 }, { userId: 'ben', amount: 770 }],
  };
  beforeEach(() => Expense.findByUserIdAndExpenseId.mockResolvedValue(existing));

  test('re-assigning items recomputes the splits', async () => {
    const res = await request(app).put('/api/expenses/e1').send({
      items: [{ ...items[0], assignees: ['amy', 'cindy'] }, items[1]],
    });
    expect(res.status).toBe(200);
    const update = Expense.update.mock.calls[0][1];
    expect(byUser(update.splits)).toEqual({ amy: 165, cindy: 165, ben: 770 });
    expect(update.receipt.key).toBe('receipts/g1/123-abc.jpg');
  });

  test('switching to an equal split clears the item assignments but keeps the photo', async () => {
    const res = await request(app).put('/api/expenses/e1').send({
      splitType: 'equal', amount: 1100,
      splits: [{ userId: 'amy', amount: 550 }, { userId: 'ben', amount: 550 }],
    });
    expect(res.status).toBe(200);
    const update = Expense.update.mock.calls[0][1];
    expect(update.splitType).toBe('equal');
    expect(update.items).toEqual([]);
    expect(byUser(update.splits)).toEqual({ amy: 550, ben: 550 });
    expect(update.receipt.key).toBe('receipts/g1/123-abc.jpg');
  });
});

describe('POST /api/receipts/scan', () => {
  const image = 'data:image/jpeg;base64,' + Buffer.from('fake').toString('base64');
  const recognized = {
    merchant: '好味小館', date: '2026-11-05', currency: 'TWD', items, adjustments: [], total: 1000,
    itemsTotal: 1000, difference: 0, model: 'gemini-3.8-flash',
  };

  test('recognizes, then stores the photo privately', async () => {
    gcs.validateImage.mockReturnValue({ isValid: true, contentType: 'image/jpeg' });
    recognizeReceipt.mockResolvedValue(recognized);
    gcs.uploadReceipt.mockResolvedValue('receipts/g1/1-x.jpg');
    const res = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', image });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.receipt.key).toBe('receipts/g1/1-x.jpg');
    expect(gcs.uploadReceipt).toHaveBeenCalledWith(expect.any(Buffer), 'g1', 'image/jpeg');
  });

  test('non-members get 404 and nothing is recognized', async () => {
    const res = await request(app).post('/api/receipts/scan').send({ groupId: 'other', image });
    expect(res.status).toBe(404);
    expect(recognizeReceipt).not.toHaveBeenCalled();
  });

  test('invalid images are rejected before calling the model', async () => {
    gcs.validateImage.mockReturnValue({ isValid: false, error: 'Invalid base64 format' });
    const res = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', image: 'nope' });
    expect(res.status).toBe(400);
    expect(recognizeReceipt).not.toHaveBeenCalled();
  });

  test('no items found → 422 and the photo is not stored', async () => {
    gcs.validateImage.mockReturnValue({ isValid: true, contentType: 'image/jpeg' });
    recognizeReceipt.mockRejectedValue(new ReceiptRecognitionError('NO_ITEMS', 'No items found on this image'));
    const res = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', image });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('NO_ITEMS');
    expect(gcs.uploadReceipt).not.toHaveBeenCalled();
  });

  test('item language defaults to original and is passed through', async () => {
    gcs.validateImage.mockReturnValue({ isValid: true, contentType: 'image/jpeg' });
    recognizeReceipt.mockResolvedValue(recognized);
    gcs.uploadReceipt.mockResolvedValue('receipts/g1/1-x.jpg');
    await request(app).post('/api/receipts/scan').send({ groupId: 'g1', image });
    expect(recognizeReceipt).toHaveBeenLastCalledWith(expect.any(String), 'image/jpeg', { itemLanguage: 'original' });
    await request(app).post('/api/receipts/scan').send({ groupId: 'g1', image, itemLanguage: 'en' });
    expect(recognizeReceipt).toHaveBeenLastCalledWith(expect.any(String), 'image/jpeg', { itemLanguage: 'en' });
  });

  test('unsupported item language → 400 before calling the model', async () => {
    const res = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', image, itemLanguage: 'klingon' });
    expect(res.status).toBe(400);
    expect(recognizeReceipt).not.toHaveBeenCalled();
  });
});

describe('original names from translated scans', () => {
  test('are kept on save, and untranslated items get no originalName field', async () => {
    const res = await request(app).post('/api/expenses').send({
      ...baseBody,
      items: [{ ...items[0], name: 'Fried rice', originalName: '炒飯' }, items[1]],
      adjustments: [{ type: 'service_charge', label: 'Service charge', originalLabel: '服務費', amount: 100 }],
    });
    expect(res.status).toBe(201);
    const saved = Expense.create.mock.calls[0][0];
    expect(saved.items[0].originalName).toBe('炒飯');
    expect('originalName' in saved.items[1]).toBe(false); // Firestore rejects undefined values
    expect(saved.adjustments[0].originalLabel).toBe('服務費');
  });
});

describe('tax refunds', () => {
  const refundItems = [
    { name: '面膜', quantity: 1, amount: 1100, refundRate: 10, assignees: ['amy'] },
    { name: '行李箱', quantity: 1, amount: 8800, assignees: ['ben'] },
  ];

  test('POST stores the refund and takes it off the item sharer only', async () => {
    const res = await request(app).post('/api/expenses').send({
      ...baseBody, currency: 'JPY', amount: 9800, items: refundItems, adjustments: [], taxRefund: { received: 100 },
    });
    expect(res.status).toBe(201);
    const saved = Expense.create.mock.calls[0][0];
    expect(byUser(saved.splits)).toEqual({ amy: 1000, ben: 8800 });
    expect(saved.taxRefund).toEqual({ received: 100 });
    expect(saved.items[0].refundRate).toBe(10);
    expect('refundRate' in saved.items[1]).toBe(false);
  });

  test('POST rejects an amount that is not net of the refund', async () => {
    const res = await request(app).post('/api/expenses').send({
      ...baseBody, currency: 'JPY', amount: 9900, items: refundItems, adjustments: [], taxRefund: { received: 100 },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('TOTAL_MISMATCH');
  });

  test('PUT adds a refund to an existing itemized expense', async () => {
    Expense.findByUserIdAndExpenseId.mockResolvedValue({
      id: 'e1', group: 'g1', amount: 9900, currency: 'JPY', splitType: 'itemized',
      items: refundItems, adjustments: [], taxRefund: null,
      splits: [{ userId: 'amy', amount: 1100 }, { userId: 'ben', amount: 8800 }],
    });
    const res = await request(app).put('/api/expenses/e1').send({ amount: 9810, taxRefund: { received: 90 } });
    expect(res.status).toBe(200);
    const update = Expense.update.mock.calls[0][1];
    expect(update.taxRefund).toEqual({ received: 90 });
    expect(byUser(update.splits)).toEqual({ amy: 1010, ben: 8800 });
  });

  test('PUT with an empty refund removes it', async () => {
    Expense.findByUserIdAndExpenseId.mockResolvedValue({
      id: 'e1', group: 'g1', amount: 9800, currency: 'JPY', splitType: 'itemized',
      items: refundItems, adjustments: [], taxRefund: { received: 100 },
      splits: [{ userId: 'amy', amount: 1000 }, { userId: 'ben', amount: 8800 }],
    });
    const res = await request(app).put('/api/expenses/e1').send({ amount: 9900, taxRefund: null });
    expect(res.status).toBe(200);
    const update = Expense.update.mock.calls[0][1];
    expect(update.taxRefund).toBeNull();
    expect(byUser(update.splits)).toEqual({ amy: 1100, ben: 8800 });
  });
});

describe('multi-receipt scanning, storage, and streaming', () => {
  const img1 = 'data:image/jpeg;base64,' + Buffer.from('page1').toString('base64');
  const img2 = 'data:image/png;base64,' + Buffer.from('page2').toString('base64');
  const recognized = {
    merchant: '好味小館', date: '2026-12-22', currency: 'TWD', items, adjustments: [], total: 1000,
    itemsTotal: 1000, difference: 0, model: 'gemini-3.8-flash',
  };

  test('POST /api/receipts/scan scans multiple images together and returns receipts array', async () => {
    gcs.validateImage
      .mockReturnValueOnce({ isValid: true, contentType: 'image/jpeg', sizeInBytes: 5 })
      .mockReturnValueOnce({ isValid: true, contentType: 'image/png', sizeInBytes: 5 });
    recognizeReceipts.mockResolvedValue(recognized);
    gcs.uploadReceipt
      .mockResolvedValueOnce('receipts/g1/1-a.jpg')
      .mockResolvedValueOnce('receipts/g1/2-b.png');

    const res = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', images: [img1, img2] });
    expect(res.status).toBe(200);
    expect(recognizeReceipts).toHaveBeenCalledWith(
      [
        { base64: Buffer.from('page1').toString('base64'), mimeType: 'image/jpeg' },
        { base64: Buffer.from('page2').toString('base64'), mimeType: 'image/png' },
      ],
      { itemLanguage: 'original' }
    );
    expect(res.body.receipts.map(r => r.key)).toEqual(['receipts/g1/1-a.jpg', 'receipts/g1/2-b.png']);
    expect(res.body.receipt.key).toBe('receipts/g1/1-a.jpg');
  });

  test('POST /api/receipts/scan supports mixed entries (reusing existing GCS key without re-uploading)', async () => {
    gcs.readReceiptBuffer.mockResolvedValue({ buffer: Buffer.from('saved1'), contentType: 'image/jpeg' });
    gcs.validateImage.mockReturnValue({ isValid: true, contentType: 'image/png', sizeInBytes: 5 });
    recognizeReceipts.mockResolvedValue(recognized);
    gcs.uploadReceipt.mockResolvedValue('receipts/g1/2-new.png');

    const res = await request(app).post('/api/receipts/scan').send({
      groupId: 'g1',
      entries: [{ key: 'receipts/g1/1-old.jpg' }, { image: img2 }],
    });
    expect(res.status).toBe(200);
    expect(gcs.validateImage).toHaveBeenCalledWith(img2, { checkMagicBytes: true });
    expect(gcs.readReceiptBuffer).toHaveBeenCalledWith('receipts/g1/1-old.jpg', 10 * 1024 * 1024);
    expect(gcs.uploadReceipt).toHaveBeenCalledTimes(1);
    expect(res.body.receipts.map(r => r.key)).toEqual(['receipts/g1/1-old.jpg', 'receipts/g1/2-new.png']);
  });

  test('POST /api/receipts/scan rejects >10 images, empty array, traversal keys, duplicates, and oversized total', async () => {
    let res = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', images: [] });
    expect(res.status).toBe(400);

    res = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', images: Array(11).fill(img1) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/At most 10/);

    res = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', entries: [{ key: 'receipts/g1/../g2/1.jpg' }] });
    expect(res.status).toBe(400);
    expect(gcs.readReceiptBuffer).not.toHaveBeenCalled();

    gcs.readReceiptBuffer.mockResolvedValue({ buffer: Buffer.from('saved1'), contentType: 'image/jpeg' });
    res = await request(app).post('/api/receipts/scan').send({
      groupId: 'g1',
      entries: [{ key: 'receipts/g1/1.jpg' }, { key: 'receipts/g1/1.jpg' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Duplicate/);

    gcs.validateImage.mockReturnValue({ isValid: true, contentType: 'image/jpeg', sizeInBytes: 7 * 1024 * 1024 });
    res = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', images: [img1, img1, img1] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/too large in total/i);
    expect(recognizeReceipts).not.toHaveBeenCalled();

    // Non-array images/entries and malformed entries (both or neither image/key)
    expect((await request(app).post('/api/receipts/scan').send({ groupId: 'g1', images: img1 })).status).toBe(400);
    expect((await request(app).post('/api/receipts/scan').send({ groupId: 'g1', entries: 'bad' })).status).toBe(400);
    expect((await request(app).post('/api/receipts/scan').send({
      groupId: 'g1', entries: [{ key: 'receipts/g1/1.jpg', image: img1 }],
    })).status).toBe(400);
    expect((await request(app).post('/api/receipts/scan').send({ groupId: 'g1', entries: [{}] })).status).toBe(400);

    // Remaining budget caps readReceiptBuffer call on mixed new + existing entries
    gcs.readReceiptBuffer.mockClear();
    gcs.validateImage.mockReturnValue({ isValid: true, contentType: 'image/jpeg', sizeInBytes: 10 * 1024 * 1024 });
    const tooLargeErr = Object.assign(new Error('Stored receipt image exceeds size limit'), { code: 'RECEIPT_TOO_LARGE' });
    gcs.readReceiptBuffer.mockRejectedValueOnce(tooLargeErr);
    res = await request(app).post('/api/receipts/scan').send({
      groupId: 'g1',
      entries: [{ image: img1 }, { key: 'receipts/g1/big.jpg' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/too large in total/i);
    expect(gcs.readReceiptBuffer).toHaveBeenCalledWith('receipts/g1/big.jpg', 8 * 1024 * 1024);
  });

  test('POST /api/receipts/scan returns 404 for missing key (code 404) and 500 for unexpected GCS error', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const notFound = Object.assign(new Error('No such object'), { code: 404 });
    gcs.readReceiptBuffer.mockRejectedValueOnce(notFound);
    const res404 = await request(app).post('/api/receipts/scan').send({
      groupId: 'g1',
      entries: [{ key: 'receipts/g1/missing.jpg' }],
    });
    expect(res404.status).toBe(404);

    gcs.readReceiptBuffer.mockRejectedValueOnce(new Error('IAM permission denied'));
    const res500 = await request(app).post('/api/receipts/scan').send({
      groupId: 'g1',
      entries: [{ key: 'receipts/g1/forbidden.jpg' }],
    });
    expect(res500.status).toBe(500);
    expect(recognizeReceipt).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  test('POST /api/receipts/scan enforces per-user rate limit (429 with Retry-After)', async () => {
    gcs.validateImage.mockReturnValue({ isValid: false, error: 'bad' });
    for (let i = 0; i < 30; i += 1) {
      const r = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', image: 'x' });
      expect(r.status).toBe(400);
    }
    const limited = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', image: 'x' });
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
  });

  test('POST /api/receipts/scan caps concurrent in-flight scans (503 with Retry-After)', async () => {
    gcs.validateImage.mockReturnValue({ isValid: true, contentType: 'image/jpeg', sizeInBytes: 5 });
    gcs.uploadReceipt.mockResolvedValue('receipts/g1/1.jpg');
    const resolvers = [];
    recognizeReceipt.mockImplementation(() => new Promise((resolve) => { resolvers.push(() => resolve(recognized)); }));

    const pending = [0, 1, 2].map(() => request(app).post('/api/receipts/scan').send({ groupId: 'g1', image: img1 }).then(r => r));
    // Wait until all 3 in-flight requests have entered recognizeReceipt
    for (let i = 0; i < 50 && resolvers.length < 3; i += 1) {
      await new Promise(r => setTimeout(r, 10));
    }
    expect(resolvers).toHaveLength(3);

    const fourth = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', image: img1 });
    expect(fourth.status).toBe(503);
    expect(fourth.headers['retry-after']).toBe('5');

    resolvers.forEach(fn => fn());
    const done = await Promise.all(pending);
    expect(done.every(r => r.status === 200)).toBe(true);
  });

  test('POST /api/receipts/scan deletes earlier uploads if a later upload in the batch fails', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    gcs.validateImage.mockReturnValue({ isValid: true, contentType: 'image/jpeg', sizeInBytes: 5 });
    recognizeReceipts.mockResolvedValue(recognized);
    gcs.uploadReceipt
      .mockResolvedValueOnce('receipts/g1/1-a.jpg')
      .mockRejectedValueOnce(new Error('GCS write error'));
    gcs.deleteReceipt.mockResolvedValue();

    const res = await request(app).post('/api/receipts/scan').send({ groupId: 'g1', images: [img1, img2] });
    expect(res.status).toBe(500);
    expect(gcs.deleteReceipt).toHaveBeenCalledWith('receipts/g1/1-a.jpg');
    errSpy.mockRestore();
  });

  test('POST and PUT /api/expenses save, filter, preserve, and clear receipts array', async () => {
    const postRes = await request(app).post('/api/expenses').send({
      ...baseBody,
      receipts: [
        { key: 'receipts/g1/1-a.jpg', merchant: 'Store A' },
        { key: 'receipts/other/evil.jpg', merchant: 'Evil' },
        { key: 'receipts/g1/../other/evil.jpg', merchant: 'Traversal' },
        { key: 'receipts/g1/1-a.jpg', merchant: 'Duplicate' },
        { key: 'receipts/g1/2-b.jpg', merchant: 'Store A' },
      ],
    });
    expect(postRes.status).toBe(201);
    const saved = Expense.create.mock.calls[0][0];
    expect(saved.receipts.map(r => r.key)).toEqual(['receipts/g1/1-a.jpg', 'receipts/g1/2-b.jpg']);
    expect(saved.receipt.key).toBe('receipts/g1/1-a.jpg');

    Expense.findByUserIdAndExpenseId.mockResolvedValue({
      id: 'e1', group: 'g1', amount: 1100, currency: 'TWD', splitType: 'itemized',
      items, adjustments: baseBody.adjustments,
      receipt: { key: 'receipts/g1/1-a.jpg' },
      receipts: [{ key: 'receipts/g1/1-a.jpg' }, { key: 'receipts/g1/2-b.jpg' }],
      splits: [{ userId: 'amy', amount: 330 }, { userId: 'ben', amount: 770 }],
    });

    const keepRes = await request(app).put('/api/expenses/e1').send({ description: 'Renamed' });
    expect(keepRes.status).toBe(200);
    expect(Expense.update.mock.calls[0][1].receipts).toHaveLength(2);

    const clearRes = await request(app).put('/api/expenses/e1').send({ receipts: [] });
    expect(clearRes.status).toBe(200);
    expect(Expense.update.mock.calls[1][1].receipts).toEqual([]);
    expect(Expense.update.mock.calls[1][1].receipt).toBeNull();

    expect((await request(app).put('/api/expenses/e1').send({ receipts: 'bad' })).status).toBe(400);
    expect((await request(app).post('/api/expenses').send({ ...baseBody, receipts: 'bad' })).status).toBe(400);
  });

  test('GET /api/expenses/:id/receipt and /:id/receipts/:index stream with safe headers and fail closed without group', async () => {
    Expense.findByUserIdAndExpenseId.mockResolvedValue({
      id: 'e1', group: 'g1',
      receipt: { key: 'receipts/g1/1-a.jpg' },
      receipts: [{ key: 'receipts/g1/1-a.jpg' }, { key: 'receipts/g1/2-b.png' }],
    });
    gcs.openReceipt
      .mockResolvedValueOnce({ stream: Readable.from(Buffer.from('jpg-bytes')), contentType: 'image/jpeg' })
      .mockResolvedValueOnce({ stream: Readable.from(Buffer.from('png-bytes')), contentType: 'image/png' });

    const first = await request(app).get('/api/expenses/e1/receipt');
    expect(first.status).toBe(200);
    expect(first.headers['x-content-type-options']).toBe('nosniff');
    expect(first.headers['content-disposition']).toContain('attachment');
    expect(first.headers['cache-control']).toBe('private, no-store');
    expect(first.headers['content-security-policy']).toContain('sandbox');
    expect(gcs.openReceipt).toHaveBeenNthCalledWith(1, 'receipts/g1/1-a.jpg');

    const second = await request(app).get('/api/expenses/e1/receipts/1');
    expect(second.status).toBe(200);
    expect(second.headers['content-type']).toMatch(/image\/png/);
    expect(gcs.openReceipt).toHaveBeenNthCalledWith(2, 'receipts/g1/2-b.png');

    expect((await request(app).get('/api/expenses/e1/receipts/2')).status).toBe(404);
    expect((await request(app).get('/api/expenses/e1/receipts/abc')).status).toBe(400);

    // Fail closed if expense has no group (even if a malformed doc carries a receipt key)
    Expense.findByUserIdAndExpenseId.mockResolvedValueOnce({
      id: 'e-nogroup', group: null,
      receipt: { key: 'receipts/g1/1-a.jpg' },
    });
    expect((await request(app).get('/api/expenses/e-nogroup/receipt')).status).toBe(404);
  });
});
