// Tests for multi-payer balances/reports and group/settlement routes.
const express = require('express');
const request = require('supertest');

jest.mock('../src/config/firestore', () => ({ db: {} }));
jest.mock('../src/utils/auth', () => ({
  authMiddleware: (req, res, next) => { req.user = { id: 'u1' }; next(); },
}));
jest.mock('../src/models/Group');
jest.mock('../src/models/Expense');
jest.mock('../src/models/Settlement');
jest.mock('../src/models/User');
jest.mock('../src/utils/gcs', () => ({
  validateImage: jest.fn(),
  uploadGroupPhoto: jest.fn(),
  deleteGroupPhoto: jest.fn(),
  uploadReceipt: jest.fn(),
  openReceipt: jest.fn(),
}));

const Group = require('../src/models/Group');
const Expense = require('../src/models/Expense');
const Settlement = require('../src/models/Settlement');
const User = require('../src/models/User');
const { calculateOptimizedGroupBalances } = require('../src/services/optimizedBalanceService');

const app = express();
app.use(express.json());
app.use('/api/groups', require('../src/routes/groups'));
app.use('/api/settlements', require('../src/routes/settlements'));
app.use('/api/reports', require('../src/routes/reports'));

const makeUserMap = () => new Map([
  ['u1', { id: 'u1', name: 'Alice', email: 'a@example.com', toJSON() { return { id: 'u1', name: 'Alice', email: 'a@example.com' }; } }],
  ['u2', { id: 'u2', name: 'Bob', email: 'b@example.com', toJSON() { return { id: 'u2', name: 'Bob', email: 'b@example.com' }; } }],
  ['u3', { id: 'u3', name: 'Charlie', email: 'c@example.com', toJSON() { return { id: 'u3', name: 'Charlie', email: 'c@example.com' }; } }],
]);

beforeEach(() => {
  jest.clearAllMocks();
  User.findByIds.mockImplementation(async () => makeUserMap());
  User.findById.mockImplementation(async (id) => makeUserMap().get(id) || null);
  User.removeFromGroup.mockResolvedValue({});
});

describe('optimizedBalanceService with multiple payers', () => {
  test('calculates group balances accurately without [object Object] keys', async () => {
    Expense.findByGroupId.mockResolvedValue([
      {
        id: 'e1',
        amount: 300,
        currency: 'TWD',
        isMultiplePayers: true,
        paidBy: [
          { userId: 'u1', amount: 200 },
          { userId: 'u2', amount: 100 },
        ],
        splits: [
          { userId: 'u1', amount: 100 },
          { userId: 'u2', amount: 100 },
          { userId: 'u3', amount: 100 },
        ],
      },
    ]);
    Settlement.findByGroupId.mockResolvedValue([]);

    const result = await calculateOptimizedGroupBalances('u1', 'g1');
    expect(result.balances).toEqual([
      expect.objectContaining({
        user: expect.objectContaining({ id: 'u3' }),
        amount: 100,
        currency: 'TWD',
        type: 'owes_you',
      }),
    ]);
  });
});

describe('Group routes (PUT / DELETE)', () => {
  test('PUT /api/groups/:id updates name and description when user is admin', async () => {
    const groupDoc = {
      id: 'g1',
      name: 'Old Name',
      description: 'Old Desc',
      members: [{ user: 'u1', role: 'admin' }],
      isAdmin: (uid) => uid === 'u1',
      save: jest.fn().mockResolvedValue(true),
    };
    Group.findById.mockResolvedValue(groupDoc);

    const res = await request(app)
      .put('/api/groups/g1')
      .send({ name: 'New Name', description: 'New Desc' });

    expect(res.status).toBe(200);
    expect(groupDoc.name).toBe('New Name');
    expect(groupDoc.description).toBe('New Desc');
    expect(groupDoc.save).toHaveBeenCalled();
  });

  test('DELETE /api/groups/:id deletes empty group when user is admin', async () => {
    Group.findByUserIdAndGroupId.mockResolvedValue({
      id: 'g1',
      members: [{ user: 'u1', role: 'admin' }],
      isAdmin: (uid) => uid === 'u1',
    });
    Expense.findByGroupId.mockResolvedValue([]);
    Group.delete.mockResolvedValue(true);

    const res = await request(app).delete('/api/groups/g1');
    expect(res.status).toBe(200);
    expect(Group.delete).toHaveBeenCalledWith('g1');
  });
});

describe('Settlement PUT /api/settlements/:id', () => {
  test('updates amount, currency, from/to, method, and notes', async () => {
    const settlementDoc = {
      id: 's1',
      from: 'u2',
      to: 'u1',
      amount: 100,
      currency: 'TWD',
      group: 'g1',
      method: 'cash',
      notes: 'old',
      recordedBy: 'u1',
      update: jest.fn().mockResolvedValue(true),
    };
    Settlement.findById.mockResolvedValue(settlementDoc);
    Group.findById.mockResolvedValue({
      id: 'g1',
      members: [{ user: 'u1' }, { user: 'u2' }, { user: 'u3' }],
    });

    const res = await request(app)
      .put('/api/settlements/s1')
      .send({
        fromUserId: 'u3',
        toUserId: 'u1',
        amount: 250,
        currency: 'JPY',
        method: 'bank_transfer',
        notes: 'updated',
      });

    expect(res.status).toBe(200);
    expect(settlementDoc.from).toBe('u3');
    expect(settlementDoc.amount).toBe(250);
    expect(settlementDoc.currency).toBe('JPY');
    expect(settlementDoc.method).toBe('bank_transfer');
    expect(settlementDoc.notes).toBe('updated');
    expect(settlementDoc.update).toHaveBeenCalled();
  });
});

describe('Reports GET /api/reports/monthly with multi-payer expense', () => {
  test('computes userPaidAmount and userAmount accurately for multi-payer expenses', async () => {
    const now = new Date();
    Expense.findByUserId.mockResolvedValue([
      {
        id: 'e1',
        description: 'Group Dinner',
        amount: 500,
        currency: 'TWD',
        category: '飲食 - 晚餐',
        group: 'g1',
        isMultiplePayers: true,
        paidBy: [
          { userId: 'u1', amount: 300 },
          { userId: 'u2', amount: 200 },
        ],
        splits: [
          { userId: 'u1', amount: 250 },
          { userId: 'u2', amount: 250 },
        ],
        date: now.toISOString(),
      },
    ]);
    Group.findById.mockResolvedValue({ id: 'g1', name: 'Trip' });

    const res = await request(app).get(`/api/reports/monthly/${now.getFullYear()}/${now.getMonth() + 1}`);
    expect(res.status).toBe(200);
    expect(res.body.summary.byCurrency.TWD.totalAmount).toBe(250);
    expect(res.body.summary.byCurrency.TWD.totalPaid).toBe(300);
    expect(res.body.summary.byCurrency.TWD.totalOwed).toBe(50);
  });

  test('filters monthly report to a specific group when groupId & scope=group are passed', async () => {
    const now = new Date();
    Group.findByUserIdAndGroupId.mockResolvedValue({ id: 'g1', name: '奧匈捷之旅' });
    Expense.findByGroupId.mockResolvedValue([
      {
        id: 'e-g1',
        description: 'Vienna Coffee',
        amount: 400,
        currency: 'TWD',
        category: '飲食 - 咖啡',
        group: 'g1',
        paidBy: 'u2',
        splits: [
          { userId: 'u2', amount: 200 },
          { userId: 'u3', amount: 200 },
        ],
        date: now.toISOString(),
      },
    ]);

    const res = await request(app).get(
      `/api/reports/monthly/${now.getFullYear()}/${now.getMonth() + 1}?groupId=g1&scope=group`
    );

    expect(res.status).toBe(200);
    expect(Expense.findByGroupId).toHaveBeenCalledWith('g1');
    expect(res.body.groupId).toBe('g1');
    expect(res.body.groupName).toBe('奧匈捷之旅');
    expect(res.body.expenses).toHaveLength(1);
    expect(res.body.expenses[0].id).toBe('e-g1');
    // User u1 wasn't in this split, so byCategory stays clean with no empty zero-amount rows
    expect(res.body.summary.byCategory).toEqual({});
  });

  test('returns 404 when requesting monthly report for a group the user is not in', async () => {
    const now = new Date();
    Group.findByUserIdAndGroupId.mockResolvedValue(null);

    const res = await request(app).get(
      `/api/reports/monthly/${now.getFullYear()}/${now.getMonth() + 1}?groupId=other-group&scope=group`
    );

    expect(res.status).toBe(404);
  });
});
