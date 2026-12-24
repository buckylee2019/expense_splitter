import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import api from '../services/api';
import AddExpense from '../pages/AddExpense';
import EditExpense from '../pages/EditExpense';
import CreateGroup from '../pages/CreateGroup';
import EditGroup from '../pages/EditGroup';
import SettlementModal from '../components/SettlementModal';
import Settlements from '../pages/Settlements';
import {
  getCurrencyOptions,
  getGroupedCurrencyOptions,
  getCurrencySymbol,
  formatCurrencyTriggerLabel,
  buildCustomCurrencyOption
} from '../data/currencies';

jest.mock('../services/api', () => ({
  get: jest.fn(),
  post: jest.fn(),
  put: jest.fn(),
  delete: jest.fn()
}));

const mockGroup = {
  id: 'g1',
  name: 'Budapest Trip',
  description: 'Central Europe',
  targetCurrency: 'TWD',
  usedCurrencies: ['HUF'],
  members: [
    { user: 'u1', userName: 'Alice', role: 'admin' },
    { user: 'u2', userName: 'Bob', role: 'member' }
  ]
};

const mockUser = {
  id: 'u1',
  name: 'Alice',
  email: 'alice@example.com'
};

const mockHufExpense = {
  id: 'e1',
  description: 'Langos',
  amount: 2500,
  currency: 'HUF',
  exchangeRateOverride: { rate: 0.09, targetCurrency: 'TWD' },
  category: '飲食 - 午餐',
  paidBy: 'u1',
  splitType: 'equal',
  splits: [
    { user: 'u1', amount: 1250 },
    { user: 'u2', amount: 1250 }
  ],
  date: '2026-12-20T12:00:00.000Z'
};

beforeEach(() => {
  jest.clearAllMocks();
  api.get.mockImplementation((url, config) => {
    if (url === '/api/groups/g1') return Promise.resolve({ data: mockGroup });
    if (url === '/api/groups') return Promise.resolve({ data: [mockGroup] });
    if (url === '/api/users/profile') return Promise.resolve({ data: mockUser });
    if (url === '/api/expenses/e1') return Promise.resolve({ data: mockHufExpense });
    if (url === '/api/settlements') return Promise.resolve({ data: [] });
    if (url === '/api/exchange-rates') {
      const from = config?.params?.from;
      const to = config?.params?.to;
      const rate = from === 'HUF' && to === 'TWD' ? 0.088 : 1.5;
      return Promise.resolve({ data: { from, to, rate, date: config?.params?.date || '2026-12-20' } });
    }
    if (url.startsWith('/api/balances')) {
      return Promise.resolve({
        data: {
          balances: [
            {
              user: { id: 'u2', name: 'Bob' },
              amount: 4500,
              currency: 'HUF',
              type: 'you_owe'
            }
          ]
        }
      });
    }
    return Promise.resolve({ data: {} });
  });
  api.post.mockResolvedValue({ data: { id: 'new-1', group: { id: 'g-new' } } });
  api.put.mockResolvedValue({ data: {} });
});

describe('Currency helpers', () => {
  test('pins group-used currencies ahead of core 5 and keeps initial list compact', () => {
    const grouped = getGroupedCurrencyOptions({
      currentCurrency: 'TWD',
      groupCurrencies: ['HUF']
    });
    expect(grouped.primaryOptions.map((o) => o.value)).toEqual(['HUF', 'TWD', 'USD', 'EUR', 'JPY', 'GBP']);
    expect(grouped.moreOptions.some((o) => o.value === 'CZK')).toBe(true);
    expect(getCurrencySymbol('HUF')).toBe('Ft');
    expect(formatCurrencyTriggerLabel('HUF')).toBe('Ft HUF');
    expect(formatCurrencyTriggerLabel('CHF')).toBe('CHF');
    expect(formatCurrencyTriggerLabel('RSD')).toBe('RSD');
  });

  test('preserves unlisted scanned currency codes in options and supports custom 3-letter ISO codes', () => {
    const options = getCurrencyOptions('RSD');
    expect(options[0]).toEqual({ value: 'RSD', label: 'RSD' });

    expect(buildCustomCurrencyOption('rsd', getCurrencyOptions())).toEqual({
      value: 'RSD',
      label: 'Use "RSD"'
    });
    expect(buildCustomCurrencyOption('huf', getCurrencyOptions())).toBeNull();
    expect(buildCustomCurrencyOption('12', getCurrencyOptions())).toBeNull();
  });
});

describe('Compact currency picker, group targetCurrency, and manual FX override', () => {
  test('AddExpense pins group currency HUF at top, hides others behind More currencies, and supports manual FX rate override', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/groups/g1/expenses/add']}>
        <Routes>
          <Route path="/groups/:groupId/expenses/add" element={<AddExpense />} />
          <Route path="/groups/:groupId" element={<div>Group Details</div>} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByRole('button', { name: 'Add Expense' });

    // Open currency popup: HUF is pinned immediately (from group.usedCurrencies), CZK is collapsed until expanded/searched
    fireEvent.click(screen.getByText('TWD'));
    expect(await screen.findByText('HUF - Hungarian Forint')).toBeInTheDocument();
    expect(screen.queryByText('CZK - Czech Koruna')).not.toBeInTheDocument();
    expect(screen.getByText(/More currencies/i)).toBeInTheDocument();

    // Select HUF
    fireEvent.click(screen.getByText('HUF - Hungarian Forint'));
    expect(screen.getByText('HUF')).toBeInTheDocument();

    // Auto daily FX rate is fetched for HUF -> TWD (group.targetCurrency)
    const rateInput = await screen.findByLabelText(/Exchange rate from HUF to TWD/i);
    await waitFor(() => {
      expect(rateInput.value).toBe('0.088');
    });

    // Manually fine-tune rate to 0.091
    fireEvent.change(rateInput, { target: { value: '0.091' } });
    expect(await screen.findByText('Custom rate')).toBeInTheDocument();

    // Fill expense details and verify preview & submitted payload
    fireEvent.change(container.querySelector('#description'), { target: { value: 'Thermal Bath' } });
    fireEvent.change(container.querySelector('#amount'), { target: { value: '10000' } });
    expect(screen.getByText(/≈ TWD 910/)).toBeInTheDocument();

    fireEvent.click(screen.getByText('Select Category'));
    fireEvent.click(await screen.findByText('生活'));
    fireEvent.click(await screen.findByText('旅行'));
    fireEvent.click(screen.getByRole('button', { name: 'Add Expense' }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/api/expenses',
        expect.objectContaining({
          description: 'Thermal Bath',
          amount: 10000,
          currency: 'HUF',
          exchangeRateOverride: { rate: 0.091, targetCurrency: 'TWD' }
        })
      );
    });
  });

  test('AddExpense allows typing an unlisted 3-letter currency code like RSD', async () => {
    render(
      <MemoryRouter initialEntries={['/groups/g1/expenses/add']}>
        <Routes>
          <Route path="/groups/:groupId/expenses/add" element={<AddExpense />} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByRole('button', { name: 'Add Expense' });

    fireEvent.click(screen.getByText('TWD'));
    const searchInput = await screen.findByPlaceholderText(/Search currency/i);
    fireEvent.change(searchInput, { target: { value: 'rsd' } });
    fireEvent.click(screen.getByText('Use "RSD"'));

    expect(screen.getByText('RSD')).toBeInTheDocument();
  });

  test('EditExpense loads saved custom exchangeRateOverride and lets user reset to daily rate', async () => {
    render(
      <MemoryRouter initialEntries={['/groups/g1/expenses/e1/edit']}>
        <Routes>
          <Route path="/groups/:groupId/expenses/:expenseId/edit" element={<EditExpense />} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByText('Edit Expense');
    expect(screen.getByText('Ft HUF')).toBeInTheDocument();

    const rateInput = await screen.findByLabelText(/Exchange rate from HUF to TWD/i);
    await waitFor(() => {
      expect(rateInput.value).toBe('0.09');
    });
    expect(screen.getByText('Custom rate')).toBeInTheDocument();

    // Reset reverts to fetched daily rate (0.088)
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => {
      expect(rateInput.value).toBe('0.088');
    });
    expect(screen.queryByText('Custom rate')).not.toBeInTheDocument();
  });

  test('CreateGroup and EditGroup allow configuring targetCurrency', async () => {
    render(
      <MemoryRouter initialEntries={['/groups/create']}>
        <Routes>
          <Route path="/groups/create" element={<CreateGroup />} />
          <Route path="/groups/:id" element={<div>Group Page</div>} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText(/Group Name/i), { target: { value: 'Europe 2026' } });
    fireEvent.change(screen.getByLabelText(/Target Settlement Currency/i), { target: { value: 'EUR' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Group/i }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/api/groups',
        expect.objectContaining({
          name: 'Europe 2026',
          targetCurrency: 'EUR'
        })
      );
    });
  });

  test('EditGroup loads existing targetCurrency and saves changes', async () => {
    render(
      <MemoryRouter initialEntries={['/groups/g1/edit']}>
        <Routes>
          <Route path="/groups/:id/edit" element={<EditGroup />} />
          <Route path="/groups" element={<div>Groups List</div>} />
        </Routes>
      </MemoryRouter>
    );

    const targetSelect = await screen.findByLabelText(/Target Settlement Currency/i);
    expect(targetSelect.value).toBe('TWD');

    fireEvent.change(targetSelect, { target: { value: 'EUR' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith(
        '/api/groups/g1',
        expect.objectContaining({
          targetCurrency: 'EUR'
        })
      );
    });
  });

  test('SettlementModal supports HUF and unlisted currencies without falling back to TWD', () => {
    render(
      <SettlementModal
        balance={{ user: { id: 'u2', name: 'Bob' }, amount: 4500, currency: 'HUF', type: 'you_owe' }}
        groupId="g1"
        groupCurrencies={['HUF']}
        currentUser={mockUser}
        onComplete={jest.fn()}
        onCancel={jest.fn()}
      />
    );

    const currencySelect = screen.getByLabelText('Currency');
    expect(currencySelect.value).toBe('HUF');
    expect(screen.getByRole('option', { name: 'HUF - Hungarian Forint' })).toBeInTheDocument();
  });

  test('Settlements page offers HUF and auto-fills HUF from group balance', async () => {
    render(
      <MemoryRouter>
        <Settlements />
      </MemoryRouter>
    );

    await screen.findByRole('option', { name: 'Budapest Trip' });
    const groupSelect = screen.getByLabelText(/^Group$/i);
    fireEvent.change(groupSelect, { target: { value: 'g1' } });

    const currencySelect = await screen.findByLabelText(/^Currency$/i);
    await waitFor(() => {
      expect(currencySelect.value).toBe('HUF');
    });
    expect(screen.getByRole('option', { name: 'HUF - Hungarian Forint' })).toBeInTheDocument();
  });
});
