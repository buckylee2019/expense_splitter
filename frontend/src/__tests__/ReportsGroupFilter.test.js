import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import api from '../services/api';
import Reports from '../pages/Reports';

jest.mock('../services/api', () => ({
  get: jest.fn(),
  post: jest.fn(),
  put: jest.fn(),
  delete: jest.fn()
}));

jest.mock('../components/CategoryPieChart', () => ({
  __esModule: true,
  default: ({ title }) => <div data-testid="pie-chart">{title}</div>,
  getExpenseCurrencies: (expenses) => {
    const set = new Set((expenses || []).map(e => e.currency || 'TWD'));
    return Array.from(set);
  },
  parseCategory: (cat) => ({ main: cat || 'Uncategorized', sub: null })
}));

const adminUser = {
  id: 'u1',
  name: 'Admin',
  email: 'little880536@gmail.com'
};

const mockGroups = [
  { id: 'g-trip', name: '奧匈捷之旅' },
  { id: 'g-home', name: '家用' }
];

const allReport = {
  year: 2026,
  month: 12,
  groupId: null,
  groupName: null,
  expenses: [
    {
      id: 'e-trip-1',
      description: 'Vienna Coffee',
      amount: 200,
      currency: 'TWD',
      category: '飲食 - 咖啡',
      group: 'g-trip',
      groupName: '奧匈捷之旅',
      userAmount: 100,
      isPaidByUser: true,
      date: '2026-12-20T10:00:00.000Z',
      splits: [
        { userId: 'u1', userName: 'Admin', amount: 100 },
        { userId: 'u2', userName: 'Bob', amount: 100 }
      ]
    },
    {
      id: 'e-home-1',
      description: 'Home Groceries',
      amount: 500,
      currency: 'TWD',
      category: '家用 - 雜貨',
      group: 'g-home',
      groupName: '家用',
      userAmount: 250,
      isPaidByUser: false,
      date: '2026-12-21T10:00:00.000Z',
      splits: [
        { userId: 'u1', userName: 'Admin', amount: 250 },
        { userId: 'u3', userName: 'Carol', amount: 250 }
      ]
    }
  ],
  summary: {
    totalExpenses: 2,
    byCategory: { '飲食 - 咖啡': { TWD: 100 }, '家用 - 雜貨': { TWD: 250 } },
    byCurrency: { TWD: { count: 2, totalAmount: 350, totalPaid: 200, totalOwed: -150 } }
  }
};

const tripOnlyReport = {
  year: 2026,
  month: 12,
  groupId: 'g-trip',
  groupName: '奧匈捷之旅',
  expenses: [
    {
      id: 'e-trip-1',
      description: 'Lunch',
      amount: 200,
      currency: 'TWD',
      category: '飲食 - 午餐',
      group: 'g-trip',
      groupName: '奧匈捷之旅',
      userAmount: 100,
      isPaidByUser: true,
      date: '2026-12-20T12:00:00.000Z',
      splits: [
        { userId: 'u1', userName: 'Admin', amount: 100 },
        { userId: 'u2', userName: 'Bob', amount: 100 }
      ]
    },
    {
      id: 'e-trip-2',
      description: 'Lunch',
      amount: 300,
      currency: 'TWD',
      category: '飲食 - 午餐',
      group: 'g-trip',
      groupName: '奧匈捷之旅',
      userAmount: 150,
      isPaidByUser: false,
      date: '2026-12-21T12:00:00.000Z',
      splits: [
        { userId: 'u1', userName: 'Admin', amount: 150 },
        { userId: 'u2', userName: 'Bob', amount: 150 }
      ]
    }
  ],
  summary: {
    totalExpenses: 2,
    byCategory: { '飲食 - 午餐': { TWD: 250 } },
    byCurrency: { TWD: { count: 2, totalAmount: 250, totalPaid: 200, totalOwed: -50 } }
  }
};

beforeEach(() => {
  jest.clearAllMocks();
  api.get.mockImplementation((url) => {
    if (url === '/api/users/profile') return Promise.resolve({ data: adminUser });
    if (url === '/api/groups') return Promise.resolve({ data: mockGroups });
    if (url.includes('groupId=g-trip')) return Promise.resolve({ data: tripOnlyReport });
    if (url.startsWith('/api/reports/monthly/')) return Promise.resolve({ data: allReport });
    return Promise.resolve({ data: {} });
  });
});

describe('Reports group filtering & Matrix View', () => {
  test('re-fetches group-scoped report and excludes other groups in Matrix View, keeping duplicate descriptions', async () => {
    render(
      <MemoryRouter>
        <Reports />
      </MemoryRouter>
    );

    // Initial personal report includes Home Groceries from other group
    expect(await screen.findByText('Home Groceries')).toBeInTheDocument();

    // Switch to All Members Expenses CSV -> Select Group -> Matrix View
    fireEvent.change(screen.getByLabelText('Export Type'), { target: { value: 'all-members' } });
    fireEvent.change(await screen.findByLabelText('Select Group'), { target: { value: 'g-trip' } });
    fireEvent.change(screen.getByLabelText('Display Mode'), { target: { value: 'matrix' } });

    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith(
        expect.stringMatching(/\/api\/reports\/monthly\/\d+\/\d+\?groupId=g-trip&scope=group$/)
      );
    });

    // Other group's expense & member are excluded
    expect(screen.queryByText('Home Groceries')).not.toBeInTheDocument();
    expect(screen.queryByText('Carol')).not.toBeInTheDocument();

    // Both "Lunch" expenses from 奧匈捷之旅 appear as separate rows in the matrix table
    const lunchCells = await screen.findAllByText('Lunch');
    expect(lunchCells).toHaveLength(2);
    expect(screen.getByText(/Summary for \d+\/\d+ · 奧匈捷之旅/)).toBeInTheDocument();
    expect(screen.getByText(/Expense Details — 奧匈捷之旅 \(2 items\)/)).toBeInTheDocument();
  });
});
