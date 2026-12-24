const express = require('express');
const request = require('supertest');

// Mock Firestore before requiring services/models
const mockDocs = new Map();
jest.mock('../src/config/firestore', () => ({
  db: {
    collection: jest.fn((name) => ({
      doc: jest.fn((id) => ({
        get: jest.fn(async () => {
          const key = `${name}/${id}`;
          return mockDocs.has(key)
            ? { exists: true, data: () => mockDocs.get(key) }
            : { exists: false };
        }),
        set: jest.fn(async (data) => {
          mockDocs.set(`${name}/${id}`, data);
        })
      }))
    }))
  }
}));

jest.mock('../src/utils/auth', () => ({
  authMiddleware: (req, res, next) => {
    req.user = { id: 'u1', email: 'alice@example.com' };
    next();
  }
}));

jest.mock('../src/models/Group', () => ({
  findById: jest.fn(),
  findByUserId: jest.fn(),
  findByUserIdAndGroupId: jest.fn(),
  create: jest.fn()
}));

jest.mock('../src/models/Expense', () => ({
  findByGroupId: jest.fn(),
  findByUserId: jest.fn(),
  findByUserIdInGroup: jest.fn(),
  countByGroupId: jest.fn()
}));

jest.mock('../src/models/Settlement', () => ({
  findByGroupId: jest.fn(),
  findByUserId: jest.fn()
}));

jest.mock('../src/models/User', () => ({
  findById: jest.fn(),
  findByIds: jest.fn(),
  addToGroup: jest.fn()
}));

const exchangeRateService = require('../src/services/exchangeRateService');
const exchangeRateRoutes = require('../src/routes/exchangeRates');
const groupRoutes = require('../src/routes/groups');
const { calculateOptimizedBalances } = require('../src/services/optimizedBalanceService');
const Group = require('../src/models/Group');
const Expense = require('../src/models/Expense');
const Settlement = require('../src/models/Settlement');
const User = require('../src/models/User');

const app = express();
app.use(express.json());
app.use('/api/exchange-rates', exchangeRateRoutes);
app.use('/api/groups', groupRoutes);

beforeEach(() => {
  jest.clearAllMocks();
  mockDocs.clear();
  exchangeRateService.clearCache();
  exchangeRateService.setFetcher(null);
});

describe('Daily exchange rate service & Firestore cache', () => {
  test('fetches date-specific USD rate table once, computes cross-rate HUF->TWD, and caches in Firestore', async () => {
    const fetcher = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        date: '2026-12-20',
        usd: {
          usd: 1,
          twd: 32,
          huf: 400,
          eur: 0.92,
          jpy: 150,
          gbp: 0.79,
          krw: 1400,
          cad: 1.4,
          aud: 1.55,
          chf: 0.88,
          czk: 24,
          pln: 4.1
        }
      })
    }));
    exchangeRateService.setFetcher(fetcher);

    const first = await exchangeRateService.getExchangeRate('HUF', 'TWD', '2026-12-20T15:30:00Z');
    expect(first.rate).toBeCloseTo(0.08, 6);
    expect(first.date).toBe('2026-12-20');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(mockDocs.has('exchange_rates/2026-12-20')).toBe(true);

    // Clear in-memory cache; second lookup should hit Firestore without calling external fetcher again
    exchangeRateService.clearCache();
    const second = await exchangeRateService.getExchangeRate('EUR', 'TWD', '2026-12-20');
    expect(second.rate).toBeCloseTo(32 / 0.92, 4);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test('convertExpense rounds zero-decimal target splits cleanly and honors matching manual override', async () => {
    mockDocs.set('exchange_rates/2026-12-20', {
      date: '2026-12-20',
      effectiveDate: '2026-12-20',
      base: 'USD',
      rates: { USD: 1, TWD: 32, HUF: 400, EUR: 1 }
    });

    // 1000 HUF @ 0.08 = 80 TWD split 3 ways -> 27 + 27 + 26 = 80
    const autoConverted = await exchangeRateService.convertExpense(
      {
        id: 'e1',
        amount: 1000,
        currency: 'HUF',
        date: '2026-12-20',
        paidBy: 'u1',
        splits: [
          { user: 'u1', amount: 334 },
          { user: 'u2', amount: 333 },
          { user: 'u3', amount: 333 }
        ]
      },
      'TWD'
    );
    expect(autoConverted.isCustom).toBe(false);
    expect(autoConverted.amount).toBe(80);
    expect(autoConverted.splits.reduce((s, x) => s + x.amount, 0)).toBe(80);
    expect(autoConverted.splits.every((s) => Number.isInteger(s.amount))).toBe(true);

    // Manual override matching targetCurrency takes priority over daily rate
    const customConverted = await exchangeRateService.convertExpense(
      {
        id: 'e2',
        amount: 1000,
        currency: 'HUF',
        date: '2026-12-20',
        exchangeRateOverride: { rate: 0.09, targetCurrency: 'TWD' },
        paidBy: 'u1',
        splits: [
          { user: 'u1', amount: 500 },
          { user: 'u2', amount: 500 }
        ]
      },
      'TWD'
    );
    expect(customConverted.isCustom).toBe(true);
    expect(customConverted.rate).toBe(0.09);
    expect(customConverted.amount).toBe(90);
    expect(customConverted.splits.map((s) => s.amount)).toEqual([45, 45]);

    // Override for a different targetCurrency is ignored and falls back to daily rate
    const switchedTarget = await exchangeRateService.convertExpense(
      {
        id: 'e3',
        amount: 1000,
        currency: 'HUF',
        date: '2026-12-20',
        exchangeRateOverride: { rate: 0.09, targetCurrency: 'TWD' },
        paidBy: 'u1',
        splits: [
          { user: 'u1', amount: 500 },
          { user: 'u2', amount: 500 }
        ]
      },
      'EUR'
    );
    expect(switchedTarget.isCustom).toBe(false);
    expect(switchedTarget.targetCurrency).toBe('EUR');
    expect(switchedTarget.amount).toBe(2.5);
  });
});

describe('Exchange rate API, group targetCurrency, and unified balances', () => {
  test('GET /api/exchange-rates returns daily cross rate and validates query params', async () => {
    mockDocs.set('exchange_rates/2026-12-20', {
      date: '2026-12-20',
      effectiveDate: '2026-12-20',
      base: 'USD',
      rates: { USD: 1, TWD: 32, HUF: 400 }
    });

    const bad = await request(app).get('/api/exchange-rates?from=HUF');
    expect(bad.status).toBe(400);

    const ok = await request(app).get('/api/exchange-rates?from=HUF&to=TWD&date=2026-12-20');
    expect(ok.status).toBe(200);
    expect(ok.body.rate).toBeCloseTo(0.08, 6);
    expect(ok.body.from).toBe('HUF');
    expect(ok.body.to).toBe('TWD');
  });

  test('PUT /api/groups/:id updates and clears targetCurrency', async () => {
    const groupDoc = {
      id: 'g1',
      name: 'Central Europe',
      description: '',
      targetCurrency: null,
      isAdmin: () => true,
      save: jest.fn().mockResolvedValue(true)
    };
    Group.findById.mockResolvedValue(groupDoc);

    const setRes = await request(app)
      .put('/api/groups/g1')
      .send({ targetCurrency: 'twd' });
    expect(setRes.status).toBe(200);
    expect(groupDoc.targetCurrency).toBe('TWD');

    const clearRes = await request(app)
      .put('/api/groups/g1')
      .send({ targetCurrency: null });
    expect(clearRes.status).toBe(200);
    expect(groupDoc.targetCurrency).toBeNull();
  });

  test('calculateOptimizedBalances unifies HUF (daily rate), EUR (custom rate), and TWD settlement into targetCurrency', async () => {
    mockDocs.set('exchange_rates/2026-12-20', {
      date: '2026-12-20',
      effectiveDate: '2026-12-20',
      base: 'USD',
      rates: { USD: 1, TWD: 32, HUF: 400, EUR: 0.9 }
    });

    Group.findById.mockResolvedValue({ id: 'g1', name: 'Trip', targetCurrency: 'TWD' });
    Expense.findByGroupId.mockResolvedValue([
      // Alice paid 10,000 HUF @ 0.08 = 800 TWD split equally -> Bob owes Alice 400 TWD
      {
        id: 'e1',
        group: 'g1',
        amount: 10000,
        currency: 'HUF',
        date: '2026-12-20',
        paidBy: 'u1',
        splits: [
          { user: 'u1', amount: 5000 },
          { user: 'u2', amount: 5000 }
        ]
      },
      // Alice paid 10 EUR with manual override 35 TWD/EUR = 350 TWD split equally -> Bob owes Alice 175 TWD
      {
        id: 'e2',
        group: 'g1',
        amount: 10,
        currency: 'EUR',
        date: '2026-12-20',
        exchangeRateOverride: { rate: 35, targetCurrency: 'TWD' },
        paidBy: 'u1',
        splits: [
          { user: 'u1', amount: 5 },
          { user: 'u2', amount: 5 }
        ]
      }
    ]);
    // Bob settled 200 TWD -> remaining owed by Bob to Alice = 400 + 175 - 200 = 375 TWD
    Settlement.findByGroupId.mockResolvedValue([
      { id: 's1', group: 'g1', from: 'u2', to: 'u1', amount: 200, currency: 'TWD', settledAt: '2026-12-21' }
    ]);
    User.findByIds.mockResolvedValue(
      new Map([
        ['u1', { toJSON: () => ({ id: 'u1', name: 'Alice' }) }],
        ['u2', { toJSON: () => ({ id: 'u2', name: 'Bob' }) }]
      ])
    );

    const result = await calculateOptimizedBalances('u1', 'g1');
    expect(result.balances).toHaveLength(1);
    expect(result.balances[0]).toMatchObject({
      currency: 'TWD',
      type: 'owes_you',
      amount: 375
    });
  });
});
