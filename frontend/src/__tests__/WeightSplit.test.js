import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import api from '../services/api';
import EditExpense from '../pages/EditExpense';

jest.mock('../services/api', () => ({
  get: jest.fn(),
  post: jest.fn(),
  put: jest.fn(),
  delete: jest.fn()
}));

const mockGroup = {
  id: 'g1',
  name: 'Trip',
  members: [
    { user: 'u1', userName: 'Emily', role: 'member' },
    { user: 'u2', userName: '黃郁雯', role: 'member' },
    { user: 'u3', userName: '任慶', role: 'admin' }
  ]
};

const mockUser = {
  id: 'u3',
  name: '任慶',
  email: 'renqing@example.com'
};

// Legacy weighted expense where weights were not persisted (or stale weight: 1)
// and 0-amount member (黃郁雯) was omitted from splits.
const mockLegacyWeightedExpense = {
  id: 'e1',
  description: 'Dinner',
  amount: 305.1,
  currency: 'TWD',
  category: '飲食 - 晚餐',
  paidBy: 'u3',
  splitType: 'weight',
  splits: [
    { userId: 'u1', amount: 101.7, weight: 1 },
    { userId: 'u3', amount: 203.4, weight: 1 }
  ],
  date: '2026-12-25T12:00:00.000Z'
};

beforeEach(() => {
  jest.clearAllMocks();
  api.get.mockImplementation((url) => {
    if (url === '/api/groups/g1') return Promise.resolve({ data: mockGroup });
    if (url === '/api/users/profile') return Promise.resolve({ data: mockUser });
    if (url === '/api/expenses/e1') return Promise.resolve({ data: mockLegacyWeightedExpense });
    return Promise.resolve({ data: {} });
  });
  api.put.mockResolvedValue({ data: { id: 'e1' } });
});

describe('Weight-based split editing and persistence', () => {
  test('recovers accurate shares on EditExpense, disables decrement at 0, and persists weights on save', async () => {
    render(
      <MemoryRouter initialEntries={['/groups/g1/expenses/e1/edit']}>
        <Routes>
          <Route path="/groups/:groupId/expenses/:expenseId/edit" element={<EditExpense />} />
          <Route path="/groups/:groupId/expenses/:expenseId" element={<div>Details</div>} />
        </Routes>
      </MemoryRouter>
    );

    // Wait for form to load and verify participating member count (2 of 3, not 3)
    expect(await screen.findByText('2 of 3 members')).toBeInTheDocument();

    // Open Split Configuration modal
    fireEvent.click(screen.getByText('⚖️ Weight-based Split'));

    // Verify recovered shares & percentages match amounts
    expect(screen.getByLabelText('Shares for Emily')).toHaveValue(1);
    expect(screen.getByLabelText('Shares for 黃郁雯')).toHaveValue(0);
    expect(screen.getByLabelText('Shares for 任慶')).toHaveValue(2);

    expect(screen.getByText('1 share (33.3%)')).toBeInTheDocument();
    expect(screen.getByText('0 shares (0.0%)')).toBeInTheDocument();
    expect(screen.getByText('2 shares (66.7%)')).toBeInTheDocument();

    // Zero-share member has decrement disabled and excluded styling
    const huangDecrease = screen.getByLabelText('Decrease shares for 黃郁雯');
    expect(huangDecrease).toBeDisabled();
    expect(huangDecrease.closest('.split-item')).toHaveClass('excluded');

    // Increasing 黃郁雯 preserves Emily (1) and 任慶 (2) instead of resetting them to 1
    fireEvent.click(screen.getByLabelText('Increase shares for 黃郁雯'));
    expect(screen.getByLabelText('Shares for 黃郁雯')).toHaveValue(0.5);
    expect(screen.getByLabelText('Shares for Emily')).toHaveValue(1);
    expect(screen.getByLabelText('Shares for 任慶')).toHaveValue(2);

    // Close modal and save
    fireEvent.click(screen.getByText('Done'));
    expect(screen.getByText('3 of 3 members')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Update Expense'));

    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith(
        '/api/expenses/e1',
        expect.objectContaining({
          splitType: 'weight',
          splits: expect.arrayContaining([
            expect.objectContaining({ userId: 'u1', weight: 1 }),
            expect.objectContaining({ userId: 'u2', weight: 0.5 }),
            expect.objectContaining({ userId: 'u3', weight: 2 })
          ])
        })
      );
    });
  });
});
