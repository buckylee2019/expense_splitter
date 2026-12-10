import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import api from '../services/api';
import EditExpense from '../pages/EditExpense';
import AddExpense from '../pages/AddExpense';
import Settlements from '../pages/Settlements';
import GroupDetails from '../pages/GroupDetails';

jest.mock('../services/api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
    defaults: { headers: { common: {} } },
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  },
}));

const currentUser = { id: 'u1', name: 'Alice Admin', email: 'alice@example.com' };
const groupData = {
  id: 'g1',
  name: 'Test Group',
  members: [
    { user: 'u1', id: 'u1', userName: 'Alice Admin', role: 'admin' },
    { user: 'u2', id: 'u2', userName: 'Bob User', role: 'member' },
    { user: 'u3', id: 'u3', userName: 'Charlie User', role: 'member' },
  ],
};
const expenseData = {
  id: 'e1',
  description: 'Lunch',
  amount: 900,
  currency: 'TWD',
  category: '飲食 - 午餐',
  project: '玩樂',
  date: '2026-12-01T12:00:00.000Z',
  paidBy: 'u1',
  isMultiplePayers: false,
  splitType: 'equal',
  splits: [
    { userId: 'u1', amount: 300 },
    { userId: 'u2', amount: 300 },
    { userId: 'u3', amount: 300 },
  ],
  notes: '',
};

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.setItem('token', 'fake-token');
  api.get.mockImplementation((url) => {
    if (url === '/api/users/profile') return Promise.resolve({ data: currentUser });
    if (url === '/api/groups/g1') return Promise.resolve({ data: groupData });
    if (url === '/api/groups') return Promise.resolve({ data: [groupData] });
    if (url === '/api/expenses/e1') return Promise.resolve({ data: expenseData });
    if (url.startsWith('/api/expenses?')) return Promise.resolve({ data: { expenses: [expenseData], pagination: null } });
    if (url.startsWith('/api/settlements')) return Promise.resolve({ data: [] });
    if (url.startsWith('/api/balances')) return Promise.resolve({ data: { balances: [] } });
    return Promise.resolve({ data: {} });
  });
  api.post.mockResolvedValue({ data: {} });
  api.put.mockResolvedValue({ data: {} });
});

describe('Button interaction regressions', () => {
  test('EditExpense opens CategoryPopup, keeps MultiplePaidBy selection, and updates Weight splits', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/groups/g1/expenses/e1/edit']}>
        <Routes>
          <Route path="/groups/:groupId/expenses/:expenseId/edit" element={<EditExpense />} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByText('Edit Expense');
    const amountInput = container.querySelector('#amount');
    expect(amountInput).toHaveAttribute('step', 'any');

    // Category popup opens and allows choosing category
    fireEvent.click(screen.getByText('飲食 - 午餐'));
    expect(await screen.findByText('Select Category')).toBeInTheDocument();
    fireEvent.click(screen.getByText('交通'));
    fireEvent.click(await screen.findByText('計程車'));
    expect(screen.getByText('交通 - 計程車')).toBeInTheDocument();

    // Paid By -> Multiple people -> Done preserves multiple payers
    fireEvent.click(screen.getByText('Alice Admin (You)'));
    fireEvent.click(await screen.findByText('Multiple people'));
    expect(screen.queryByText('Buttchick')).not.toBeInTheDocument();
    const payerInputs = container.querySelectorAll('.enter-paid-amounts-popup input[type="number"]');
    fireEvent.change(payerInputs[0], { target: { value: '500' } });
    fireEvent.change(payerInputs[1], { target: { value: '400' } });
    fireEvent.click(screen.getByText('Done'));
    expect(screen.getByText(/2 people paid TWD900\.00/)).toBeInTheDocument();

    // Weight split + button immediately recalculates shares
    fireEvent.click(container.querySelector('.split-config-trigger'));
    fireEvent.click(screen.getByText('Weight'));
    const increaseBtns = container.querySelectorAll('.weight-increase');
    fireEvent.click(increaseBtns[0]);
    await waitFor(() => {
      const amounts = [...container.querySelectorAll('.calculated-amount')].map(el => el.textContent);
      expect(amounts).toEqual(['385.71', '257.14', '257.15']);
    });
  });

  test('AddExpense keeps submit enabled for uneven weight split (100 / 3) and supports decimal amounts', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/groups/g1/expenses/add']}>
        <Routes>
          <Route path="/groups/:groupId/expenses/add" element={<AddExpense />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => expect(container.querySelector('#amount')).toBeInTheDocument());
    const amountInput = container.querySelector('#amount');
    expect(amountInput).toHaveAttribute('step', 'any');

    fireEvent.change(amountInput, { target: { value: '100' } });
    fireEvent.click(container.querySelector('.split-config-trigger'));
    fireEvent.click(screen.getByText('Weight'));
    fireEvent.click(screen.getByText('Done'));

    const submitBtn = screen.getByRole('button', { name: 'Add Expense' });
    expect(submitBtn).not.toBeDisabled();
  });

  test('Settlements Record Settlement prevents native reload and calls api.post', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/settlements']}>
        <Settlements />
      </MemoryRouter>
    );

    await waitFor(() => expect(container.querySelector('#groupId')).not.toBeDisabled());
    fireEvent.change(container.querySelector('#groupId'), { target: { value: 'g1' } });
    await waitFor(() => expect(container.querySelector('#toUserId')).toBeInTheDocument());
    fireEvent.change(container.querySelector('#toUserId'), { target: { value: 'u2' } });
    fireEvent.change(container.querySelector('#amount'), { target: { value: '50' } });

    const form = container.querySelector('.settlement-form');
    const submitEvent = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(submitEvent);
    expect(submitEvent.defaultPrevented).toBe(true);

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/api/settlements', expect.objectContaining({
        toUserId: 'u2',
        amount: 50,
        groupId: 'g1',
      }));
      expect(container.querySelector('.settlement-form button[type="submit"]')).toHaveTextContent('Record Settlement');
    });
  });

  test('GroupDetails Show Global button displays comparison section even when global balances are empty', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/api/users/profile') return Promise.resolve({ data: currentUser });
      if (url === '/api/groups/g1') return Promise.resolve({ data: groupData });
      if (url.startsWith('/api/expenses?')) return Promise.resolve({ data: { expenses: [expenseData], pagination: null } });
      if (url.startsWith('/api/settlements')) return Promise.resolve({ data: [] });
      if (url.includes('groupId=g1')) {
        return Promise.resolve({
          data: { balances: [{ user: { id: 'u2', name: 'Bob User' }, amount: 300, currency: 'TWD', type: 'owes_you' }] }
        });
      }
      return Promise.resolve({ data: { balances: [] } });
    });

    render(
      <MemoryRouter initialEntries={['/groups/g1']}>
        <Routes>
          <Route path="/groups/:groupId" element={<GroupDetails />} />
        </Routes>
      </MemoryRouter>
    );

    const showGlobalBtn = await screen.findByText(/Show Global/);
    fireEvent.click(showGlobalBtn);
    expect(await screen.findByText(/Global vs Group Balances/)).toBeInTheDocument();
  });
});
