// receiptService normalisation, with Gemini and Google auth mocked
jest.mock('google-auth-library', () => ({
  GoogleAuth: jest.fn().mockImplementation(() => ({
    getProjectId: async () => 'test-project',
    getClient: async () => ({ getAccessToken: async () => ({ token: 'test-token' }) }),
  })),
}));

const { recognizeReceipt, recognizeReceipts } = require('../src/services/receiptService');

const geminiReturns = (parsed) => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      modelVersion: 'gemini-test',
      candidates: [{ content: { parts: [{ text: JSON.stringify(parsed) }] } }],
    }),
  });
};

describe('recognizeReceipt', () => {
  test('maps printed tax rates to refundRate and leaves it out when unknown', async () => {
    geminiReturns({
      merchant: 'ドラッグストア', date: '2026-11-03', currency: 'JPY', total: 1640, adjustments: [],
      items: [
        { name: '面膜', quantity: 1, amount: 1100, taxRate: 10 },
        { name: '抹茶餅乾', quantity: 1, amount: 540, taxRate: 8 },
      ],
    });
    const result = await recognizeReceipt('aW1n', 'image/jpeg');
    expect(result.items.map(i => i.refundRate)).toEqual([10, 8]);
    expect(result.taxRefund).toBe(0);
    expect(result.difference).toBe(0);

    geminiReturns({ currency: 'TWD', total: 100, adjustments: [], items: [{ name: '炒飯', quantity: 1, amount: 100, taxRate: null }] });
    const plain = await recognizeReceipt('aW1n', 'image/jpeg');
    expect(plain.items[0].refundRate).toBeUndefined();
  });

  test('a tax-free deduction on the receipt counts towards the total check', async () => {
    geminiReturns({
      currency: 'JPY', total: 1000, adjustments: [], taxRefund: 100,
      items: [{ name: '面膜', quantity: 1, amount: 1100, taxRate: 10 }],
    });
    const result = await recognizeReceipt('aW1n', 'image/jpeg');
    expect(result.taxRefund).toBe(100);
    expect(result.difference).toBe(0);
  });

  test('asks Gemini for tax rates and tax-free deductions', async () => {
    geminiReturns({ currency: 'TWD', total: 100, adjustments: [], items: [{ name: 'A', quantity: 1, amount: 100 }] });
    await recognizeReceipt('aW1n', 'image/jpeg');
    const request = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(request.contents[0].parts[1].text).toMatch(/taxRate/);
    expect(request.generationConfig.responseSchema.properties.taxRefund).toBeDefined();
  });

  test('sends multiple receipt images in order with deduplication and combine instructions', async () => {
    geminiReturns({
      merchant: 'Store A', date: '2026-12-22', currency: 'TWD', total: 500, adjustments: [],
      items: [
        { name: 'Item 1', quantity: 1, amount: 200 },
        { name: 'Item 2', quantity: 1, amount: 300 },
      ],
    });
    const result = await recognizeReceipts([
      { base64: 'aW1nMQ==', mimeType: 'image/jpeg' },
      { base64: 'aW1nMg==', mimeType: 'image/png' },
      { base64: 'aW1nMw==', mimeType: 'image/jpg' },
    ], { itemLanguage: 'zh-TW' });
    expect(result.items).toHaveLength(2);
    const request = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(request.contents[0].parts).toHaveLength(4);
    expect(request.contents[0].parts[0].inlineData).toEqual({ mimeType: 'image/jpeg', data: 'aW1nMQ==' });
    expect(request.contents[0].parts[1].inlineData).toEqual({ mimeType: 'image/png', data: 'aW1nMg==' });
    expect(request.contents[0].parts[2].inlineData).toEqual({ mimeType: 'image/jpeg', data: 'aW1nMw==' });
    expect(request.contents[0].parts[3].text).toMatch(/3 images/);
    expect(request.contents[0].parts[3].text).toMatch(/Do NOT duplicate overlapping/);
    expect(request.contents[0].parts[3].text).toMatch(/電子發票證明聯/);
  });

  test('returns a generic MODEL_ERROR message without leaking upstream error internals', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ error: { message: 'internal-backend-host-123 overloaded' } }),
    });
    await expect(recognizeReceipt('aW1n', 'image/jpeg')).rejects.toMatchObject({
      code: 'MODEL_ERROR',
      message: 'Could not recognize the receipt right now. Please try again.',
    });
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  test('returns NO_ITEMS when multiple images contain no receipt items', async () => {
    geminiReturns({ currency: 'TWD', total: 0, adjustments: [], items: [] });
    await expect(recognizeReceipts([
      { base64: 'aW1nMQ==', mimeType: 'image/jpeg' },
      { base64: 'aW1nMg==', mimeType: 'image/jpeg' },
    ])).rejects.toMatchObject({
      code: 'NO_ITEMS',
      message: 'No items found on these images',
    });
  });
});
