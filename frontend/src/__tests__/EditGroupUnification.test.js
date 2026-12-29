import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import api from '../services/api';
import GroupDetails from '../pages/GroupDetails';
import EditGroup from '../pages/EditGroup';

jest.mock('../services/api', () => ({
  get: jest.fn(),
  post: jest.fn(),
  put: jest.fn(),
  delete: jest.fn()
}));

const mockUser = {
  id: 'u1',
  name: 'Alice',
  email: 'alice@example.com'
};

const mockGroup = {
  id: 'g1',
  name: 'Budapest Trip',
  description: 'Central Europe',
  targetCurrency: 'TWD',
  usedCurrencies: ['HUF', 'EUR'],
  members: [
    { user: 'u1', userName: 'Alice', email: 'alice@example.com', role: 'admin' },
    { user: 'u2', userName: 'Bob', email: '', role: 'member' }
  ]
};

beforeEach(() => {
  jest.clearAllMocks();
  api.get.mockImplementation((url) => {
    if (url === '/api/users/profile') return Promise.resolve({ data: mockUser });
    if (url === '/api/groups/g1') return Promise.resolve({ data: mockGroup });
    if (url.startsWith('/api/expenses')) return Promise.resolve({ data: { expenses: [], pagination: { totalCount: 0, hasMore: false } } });
    if (url.startsWith('/api/settlements')) return Promise.resolve({ data: [] });
    if (url.startsWith('/api/balances')) {
      return Promise.resolve({
        data: {
          balances: [
            {
              user: { id: 'u2', name: 'Bob' },
              type: 'owes_you',
              amount: 120,
              currency: 'TWD'
            }
          ],
          optimization: { enabled: url.includes('optimized=true') }
        }
      });
    }
    if (url.startsWith('/api/users')) return Promise.resolve({ data: [] });
    return Promise.resolve({ data: {} });
  });
  api.put.mockResolvedValue({ data: { group: mockGroup } });
});

describe('Unified Edit Group flow (Option A)', () => {
  test('GroupDetails banner gear links directly to EditGroup and returns to GroupDetails on Back/Save', async () => {
    render(
      <MemoryRouter initialEntries={['/groups/g1']}>
        <Routes>
          <Route path="/groups/:groupId" element={<GroupDetails />} />
          <Route path="/groups/:id/edit" element={<EditGroup />} />
          <Route path="/groups" element={<div>Groups List Page</div>} />
        </Routes>
      </MemoryRouter>
    );

    const editLink = await screen.findByRole('link', { name: 'Edit Group' });
    fireEvent.click(editLink);

    // Lands directly on unified EditGroup page (no duplicate Group Settings modal)
    expect(await screen.findByRole('heading', { name: 'Edit Group' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '← Back to Group' })).toBeInTheDocument();
    expect(screen.getByLabelText('Target Settlement Currency (Optional)')).toHaveValue('TWD');

    // Member list shows (You), omits "No email" placeholder, and hides Remove for self
    expect(screen.getByText('(You)')).toBeInTheDocument();
    expect(screen.queryByText('No email')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Alice' }));
    expect(screen.getByRole('menuitem', { name: /Remove admin/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Remove from group/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Bob' }));
    expect(screen.getByRole('menuitem', { name: /Make admin/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Remove from group/i })).toBeInTheDocument();

    // Clicking Back returns to GroupDetails instead of Groups list
    fireEvent.click(screen.getByRole('button', { name: '← Back to Group' }));
    expect(await screen.findByRole('heading', { name: 'Budapest Trip' })).toBeInTheDocument();
  });

  test('GroupDetails allows toggling Optimized / Direct transfers directly in Balances controls', async () => {
    render(
      <MemoryRouter initialEntries={['/groups/g1']}>
        <Routes>
          <Route path="/groups/:groupId" element={<GroupDetails />} />
        </Routes>
      </MemoryRouter>
    );

    const toggleBtn = await screen.findByRole('button', { name: /Optimized/i });
    expect(api.get).toHaveBeenCalledWith('/api/balances?groupId=g1&optimized=true');

    fireEvent.click(toggleBtn);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Direct/i })).toBeInTheDocument();
      expect(api.get).toHaveBeenCalledWith('/api/balances?groupId=g1');
    });
  });

  test('EditGroup defaults Back button to Groups list when opened directly', async () => {
    render(
      <MemoryRouter initialEntries={['/groups/g1/edit']}>
        <Routes>
          <Route path="/groups/:id/edit" element={<EditGroup />} />
          <Route path="/groups" element={<div>Groups List Page</div>} />
        </Routes>
      </MemoryRouter>
    );

    const backBtn = await screen.findByRole('button', { name: '← Back to Groups' });
    fireEvent.click(backBtn);
    expect(await screen.findByText('Groups List Page')).toBeInTheDocument();
  });
});
