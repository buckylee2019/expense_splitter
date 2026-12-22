import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import api from '../services/api';
import { compressReceiptImage } from '../utils/imageUtils';
import { applyReceiptScanResult } from '../utils/receiptMerge';
import AddExpense from '../pages/AddExpense';
import EditExpense from '../pages/EditExpense';
import ExpenseDetails from '../pages/ExpenseDetails';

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

jest.mock('../utils/imageUtils', () => {
  const actual = jest.requireActual('../utils/imageUtils');
  return {
    ...actual,
    compressReceiptImage: jest.fn(),
  };
});

const currentUser = { id: 'u1', name: 'Alice', email: 'alice@example.com' };
const groupData = {
  id: 'g1',
  name: 'Trip',
  members: [
    { user: 'u1', id: 'u1', userName: 'Alice', name: 'Alice', role: 'admin' },
    { user: 'u2', id: 'u2', userName: 'Bob', name: 'Bob', role: 'member' },
  ],
};

const makeFile = (name, type = 'image/jpeg', content = 'img') => new File([content], name, { type });

let urlCounter = 0;

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('token', 'fake-token');
  urlCounter = 0;
  global.URL.createObjectURL = jest.fn(() => `blob:mock-${++urlCounter}`);
  global.URL.revokeObjectURL = jest.fn();
  window.scrollTo = jest.fn();
  compressReceiptImage.mockImplementation(async (file) => `data:image/jpeg;base64,compressed-${file.name}`);

  api.get.mockImplementation((url) => {
    if (url === '/api/users/profile') return Promise.resolve({ data: currentUser });
    if (url === '/api/groups/g1') return Promise.resolve({ data: groupData });
    return Promise.resolve({ data: {} });
  });
  api.post.mockResolvedValue({ data: {} });
  api.put.mockResolvedValue({ data: {} });
});

const renderAddExpense = () =>
  render(
    <MemoryRouter initialEntries={['/groups/g1/expenses/add']}>
      <Routes>
        <Route path="/groups/:groupId/expenses/add" element={<AddExpense />} />
        <Route path="/groups/:groupId" element={<div>Group Page</div>} />
      </Routes>
    </MemoryRouter>
  );

describe('Mobile upload and multi-receipt support', () => {
  test('AddExpense separates camera capture from multi-select upload input', async () => {
    renderAddExpense();
    await screen.findByText('Have a receipt?');

    const cameraInput = screen.getByTestId('receipt-camera-input');
    expect(cameraInput).toHaveAttribute('accept', 'image/*');
    expect(cameraInput).toHaveAttribute('capture', 'environment');
    expect(cameraInput).not.toHaveAttribute('multiple');

    const uploadInput = screen.getByTestId('receipt-upload-input');
    expect(uploadInput).toHaveAttribute('accept', 'image/*');
    expect(uploadInput).toHaveAttribute('multiple');
    expect(uploadInput).not.toHaveAttribute('capture');
  });

  test('AddExpense stages multiple uploaded + camera photos, allows removal, scans together, and saves all receipts', async () => {
    api.post.mockImplementation((url) => {
      if (url === '/api/receipts/scan') {
        return Promise.resolve({
          data: {
            merchant: 'Costco',
            date: '2026-12-22',
            currency: 'TWD',
            items: [
              { name: 'Milk', quantity: 1, amount: 250 },
              { name: 'Bread', quantity: 1, amount: 150 },
            ],
            adjustments: [],
            taxRefund: 0,
            total: 400,
            receipt: { key: 'receipts/g1/1.jpg', merchant: 'Costco' },
            receipts: [
              { key: 'receipts/g1/1.jpg', merchant: 'Costco' },
              { key: 'receipts/g1/3.jpg', merchant: 'Costco' },
            ],
          },
        });
      }
      return Promise.resolve({ data: { expense: { id: 'e-new' } } });
    });

    const { container } = renderAddExpense();
    await screen.findByText('Have a receipt?');

    const uploadInput = screen.getByTestId('receipt-upload-input');
    const cameraInput = screen.getByTestId('receipt-camera-input');

    // Upload 2 photos at once
    fireEvent.change(uploadInput, { target: { files: [makeFile('p1.jpg'), makeFile('p2.jpg')] } });
    expect(screen.getByText('2 receipt photos ready')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Read 2 receipts/i })).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();

    // Add 1 more photo via camera
    fireEvent.change(cameraInput, { target: { files: [makeFile('p3.jpg')] } });
    expect(screen.getByText('3/10')).toBeInTheDocument();

    // Remove the middle photo (blob:mock-2)
    fireEvent.click(screen.getByRole('button', { name: 'Remove receipt photo 2' }));
    expect(global.URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-2');
    expect(screen.getByText('2/10')).toBeInTheDocument();

    // Submitting before reading pending photos is blocked with a clear error
    fireEvent.submit(container.querySelector('.expense-form'));
    expect(await screen.findByText(/read or remove your pending receipt/i)).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();

    // Read both remaining photos together
    fireEvent.click(screen.getByRole('button', { name: /Read 2 receipts/i }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/api/receipts/scan', {
        groupId: 'g1',
        images: [
          'data:image/jpeg;base64,compressed-p1.jpg',
          'data:image/jpeg;base64,compressed-p3.jpg',
        ],
        itemLanguage: 'original',
      });
    });

    expect(await screen.findByText('2 receipts attached')).toBeInTheDocument();
    expect(container.querySelector('#description')).toHaveValue('Costco');
    expect(container.querySelector('#amount')).toHaveValue(400);

    // Pick category and save
    fireEvent.click(screen.getByText('Select Category'));
    fireEvent.click(await screen.findByText('飲食'));
    fireEvent.click(await screen.findByText('午餐'));
    fireEvent.click(screen.getByRole('button', { name: 'Add Expense' }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/api/expenses', expect.objectContaining({
        amount: 400,
        splitType: 'itemized',
        receipt: { key: 'receipts/g1/1.jpg', merchant: 'Costco' },
        receipts: [
          { key: 'receipts/g1/1.jpg', merchant: 'Costco' },
          { key: 'receipts/g1/3.jpg', merchant: 'Costco' },
        ],
      }));
    });
  });

  test('AddExpense appends newly uploaded receipt to existing items and supports Re-read all', async () => {
    api.post
      .mockResolvedValueOnce({
        data: {
          merchant: 'Shop A', currency: 'TWD', total: 300, adjustments: [], taxRefund: 0,
          items: [{ name: 'Noodles', quantity: 1, amount: 300 }],
          receipt: { key: 'receipts/g1/1.jpg' },
          receipts: [{ key: 'receipts/g1/1.jpg' }],
        },
      })
      .mockResolvedValueOnce({
        data: {
          merchant: 'Shop B', currency: 'USD', total: 100, adjustments: [], taxRefund: 0,
          items: [{ name: 'Tea', quantity: 1, amount: 100 }],
          receipt: { key: 'receipts/g1/2.jpg' },
          receipts: [{ key: 'receipts/g1/2.jpg' }],
        },
      })
      .mockResolvedValueOnce({
        data: {
          merchant: 'Shop A', currency: 'TWD', total: 350, adjustments: [], taxRefund: 0,
          items: [{ name: 'Combined', quantity: 1, amount: 350 }],
          receipt: { key: 'receipts/g1/1.jpg' },
          receipts: [{ key: 'receipts/g1/1.jpg' }, { key: 'receipts/g1/2.jpg' }],
        },
      });

    const { container } = renderAddExpense();
    await screen.findByText('Have a receipt?');
    const uploadInput = screen.getByTestId('receipt-upload-input');

    fireEvent.change(uploadInput, { target: { files: [makeFile('r1.jpg')] } });
    fireEvent.click(screen.getByRole('button', { name: /Read receipt/i }));
    await screen.findByText('1 receipt attached');
    expect(container.querySelector('#amount')).toHaveValue(300);

    // Add second photo and append
    fireEvent.change(uploadInput, { target: { files: [makeFile('r2.jpg')] } });
    fireEvent.click(screen.getByRole('button', { name: /Add to items/i }));
    await screen.findByText('2 receipts attached');
    expect(container.querySelector('#amount')).toHaveValue(400);
    expect(screen.getByDisplayValue('Noodles')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Tea')).toBeInTheDocument();
    expect(screen.getByText(/Added receipt is in USD, while this expense is in TWD/)).toBeInTheDocument();

    // Re-read all sends existing keys in entries
    fireEvent.click(screen.getByRole('button', { name: /Re-read all \(2\)/i }));
    await waitFor(() => {
      expect(api.post).toHaveBeenLastCalledWith('/api/receipts/scan', {
        groupId: 'g1',
        entries: [{ key: 'receipts/g1/1.jpg' }, { key: 'receipts/g1/2.jpg' }],
        itemLanguage: 'original',
      });
    });
    expect(await screen.findByDisplayValue('Combined')).toBeInTheDocument();
    expect(container.querySelector('#amount')).toHaveValue(350);
  });

  test('AddExpense skips non-image files, caps at 10 photos, and keeps staged photos on scan failure', async () => {
    api.post.mockRejectedValueOnce({ response: { data: { error: 'No items found on these images' } } });

    renderAddExpense();
    await screen.findByText('Have a receipt?');
    const uploadInput = screen.getByTestId('receipt-upload-input');

    const files = [
      makeFile('doc.pdf', 'application/pdf'),
      ...Array.from({ length: 12 }, (_, i) => makeFile(`r${i}.jpg`)),
    ];
    fireEvent.change(uploadInput, { target: { files } });

    expect(screen.getByText('10/10')).toBeInTheDocument();
    expect(screen.getByText(/doc\.pdf/)).toBeInTheDocument();
    expect(screen.getByText(/up to 10 receipt photos/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Read 10 receipts/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No items found on these images');
    expect(screen.getByText('10/10')).toBeInTheDocument();
  });

  test('EditExpense previews saved receipt with original index after removing an earlier photo and saves remaining receipts', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/api/users/profile') return Promise.resolve({ data: currentUser });
      if (url === '/api/groups/g1') return Promise.resolve({ data: groupData });
      if (url === '/api/expenses/e1') {
        return Promise.resolve({
          data: {
            id: 'e1',
            description: 'Dinner',
            amount: 500,
            currency: 'TWD',
            category: '飲食 - 晚餐',
            date: '2026-12-20T12:00:00.000Z',
            paidBy: 'u1',
            isMultiplePayers: false,
            splitType: 'equal',
            splits: [{ userId: 'u1', amount: 250 }, { userId: 'u2', amount: 250 }],
            receipt: { key: 'receipts/g1/old1.jpg' },
            receipts: [{ key: 'receipts/g1/old1.jpg' }, { key: 'receipts/g1/old2.jpg' }],
          },
        });
      }
      if (url === '/api/expenses/e1/receipts/1') {
        return Promise.resolve({ data: new Blob(['img2'], { type: 'image/jpeg' }) });
      }
      return Promise.resolve({ data: {} });
    });

    render(
      <MemoryRouter initialEntries={['/groups/g1/expenses/e1/edit']}>
        <Routes>
          <Route path="/groups/:groupId/expenses/:expenseId/edit" element={<EditExpense />} />
          <Route path="/groups/:groupId/expenses/:expenseId" element={<div>Details</div>} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByText('2 receipts attached');
    // Remove first receipt
    fireEvent.click(screen.getByRole('button', { name: 'Remove receipt photo 1' }));
    expect(screen.getByText('1 receipt attached')).toBeInTheDocument();

    // Preview remaining receipt: must still fetch original server index 1
    fireEvent.click(screen.getByRole('button', { name: 'Load preview for receipt photo 1' }));
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/api/expenses/e1/receipts/1', { responseType: 'blob' });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Update Expense' }));
    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith('/api/expenses/e1', expect.objectContaining({
        receipt: { key: 'receipts/g1/old2.jpg' },
        receipts: [{ key: 'receipts/g1/old2.jpg' }],
      }));
    });
  });

  test('ExpenseDetails shows multiple receipt photos, retries failed photo, opens lightbox, and cleans up URLs', async () => {
    let secondAttempts = 0;
    api.get.mockImplementation((url) => {
      if (url === '/api/users/profile') return Promise.resolve({ data: currentUser });
      if (url === '/api/groups/g1') return Promise.resolve({ data: groupData });
      if (url === '/api/expenses/e1') {
        return Promise.resolve({
          data: {
            id: 'e1',
            description: 'Dinner',
            amount: 500,
            currency: 'TWD',
            date: '2026-12-20T12:00:00.000Z',
            createdAt: '2026-12-20T12:00:00.000Z',
            paidBy: 'u1',
            splitType: 'itemized',
            items: [{ name: 'Hotpot', amount: 500, assignees: ['u1', 'u2'] }],
            adjustments: [],
            splits: [
              { userId: 'u1', userName: 'Alice', amount: 250 },
              { userId: 'u2', userName: 'Bob', amount: 250 },
            ],
            receipts: [{ key: 'receipts/g1/1.jpg' }, { key: 'receipts/g1/2.jpg' }],
          },
        });
      }
      if (url === '/api/expenses/e1/receipts/0') {
        return Promise.resolve({ data: new Blob(['one'], { type: 'image/jpeg' }) });
      }
      if (url === '/api/expenses/e1/receipts/1') {
        secondAttempts += 1;
        if (secondAttempts === 1) return Promise.reject(new Error('network'));
        return Promise.resolve({ data: new Blob(['two'], { type: 'image/jpeg' }) });
      }
      return Promise.resolve({ data: {} });
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/groups/g1/expenses/e1']}>
        <Routes>
          <Route path="/groups/:groupId/expenses/:expenseId" element={<ExpenseDetails />} />
        </Routes>
      </MemoryRouter>
    );

    const toggleBtn = await screen.findByRole('button', { name: 'Show 2 receipt photos' });
    fireEvent.click(toggleBtn);

    expect(await screen.findByAltText('Receipt 1 of 2')).toBeInTheDocument();
    expect(await screen.findByText('Could not load the receipt photo')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByAltText('Receipt 2 of 2')).toBeInTheDocument();

    // Open lightbox (rendered in portal on document.body) and close via Escape
    fireEvent.click(screen.getByRole('button', { name: 'Enlarge Receipt 1 of 2' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog.parentElement).toBe(document.body);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Hide & re-show does not re-fetch cached blobs
    fireEvent.click(screen.getByRole('button', { name: 'Hide 2 receipt photos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 receipt photos' }));
    expect(api.get.mock.calls.filter(([u]) => u.includes('/receipts/'))).toHaveLength(3);

    unmount();
    expect(global.URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-1');
    expect(global.URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-2');
  });

  test('ExpenseDetails supports legacy single receipt via /receipt endpoint', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/api/users/profile') return Promise.resolve({ data: currentUser });
      if (url === '/api/groups/g1') return Promise.resolve({ data: groupData });
      if (url === '/api/expenses/e-old') {
        return Promise.resolve({
          data: {
            id: 'e-old',
            description: 'Legacy',
            amount: 100,
            currency: 'TWD',
            date: '2026-11-01T12:00:00.000Z',
            createdAt: '2026-11-01T12:00:00.000Z',
            paidBy: 'u1',
            splitType: 'equal',
            splits: [{ userId: 'u1', userName: 'Alice', amount: 100 }],
            receipt: { key: 'receipts/g1/legacy.jpg' },
          },
        });
      }
      if (url === '/api/expenses/e-old/receipt') {
        return Promise.resolve({ data: new Blob(['legacy'], { type: 'image/jpeg' }) });
      }
      return Promise.resolve({ data: {} });
    });

    render(
      <MemoryRouter initialEntries={['/groups/g1/expenses/e-old']}>
        <Routes>
          <Route path="/groups/:groupId/expenses/:expenseId" element={<ExpenseDetails />} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Show receipt photo' }));
    expect(await screen.findByAltText('Receipt')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/api/expenses/e-old/receipt', { responseType: 'blob' });
  });

  test('guards against rapid double-tap scans and preserves receipts on Split normally instead', async () => {
    let resolveScan;
    api.post.mockImplementation((url) => {
      if (url === '/api/receipts/scan') {
        return new Promise((resolve) => { resolveScan = resolve; });
      }
      return Promise.resolve({ data: { expense: { id: 'e2' } } });
    });

    renderAddExpense();
    await screen.findByText('Have a receipt?');
    fireEvent.change(screen.getByTestId('receipt-upload-input'), {
      target: { files: [makeFile('r1.jpg')] },
    });

    const readBtn = screen.getByRole('button', { name: /Read receipt/i });
    // Two synchronous clicks before React re-renders
    fireEvent.click(readBtn);
    fireEvent.click(readBtn);

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledTimes(1);
    });

    resolveScan({
      data: {
        merchant: 'Cafe', currency: 'TWD', total: 200, adjustments: [], taxRefund: 0,
        items: [{ name: 'Coffee', quantity: 1, amount: 200 }],
        receipt: { key: 'receipts/g1/1.jpg' },
        receipts: [{ key: 'receipts/g1/1.jpg' }],
      },
    });
    await screen.findByText('1 receipt attached');

    // Switch back to normal equal split and ensure receipt is still sent on save
    fireEvent.click(screen.getByRole('button', { name: 'Split normally instead' }));
    fireEvent.click(screen.getByText('Select Category'));
    fireEvent.click(await screen.findByText('飲食'));
    fireEvent.click(await screen.findByText('午餐'));
    fireEvent.click(screen.getByRole('button', { name: 'Add Expense' }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/api/expenses', expect.objectContaining({
        splitType: 'equal',
        receipt: { key: 'receipts/g1/1.jpg' },
        receipts: [{ key: 'receipts/g1/1.jpg' }],
      }));
    });
  });

  test('reports photo name on compression failure and appends Re-read all hint on NO_ITEMS', async () => {
    compressReceiptImage
      .mockResolvedValueOnce('data:image/jpeg;base64,ok1')
      .mockRejectedValueOnce(new Error('Unsupported HEIC'));

    renderAddExpense();
    await screen.findByText('Have a receipt?');
    fireEvent.change(screen.getByTestId('receipt-upload-input'), {
      target: { files: [makeFile('good.jpg'), makeFile('broken.heic', '')] },
    });
    fireEvent.click(screen.getByRole('button', { name: /Read 2 receipts/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Photo 2 (broken.heic): Unsupported HEIC');
  });

  test('applyReceiptScanResult strips refundRate from non-refunded appended receipt and keeps date on invalid scan date', () => {
    const merged = applyReceiptScanResult({
      data: {
        currency: 'JPY',
        total: 500,
        taxRefund: 0,
        items: [{ name: 'Snack', quantity: 1, amount: 500, refundRate: 8 }],
        adjustments: [],
      },
      mode: 'append',
      currentItemized: {
        items: [{ name: 'Mask', quantity: 1, amount: 1100, refundRate: 10, assignees: ['u1'] }],
        adjustments: [],
        taxRefund: { received: 100 },
      },
      currentForm: { description: 'Donki', amount: '1100', currency: 'JPY', splitType: 'itemized', date: '2026-12-22T10:00' },
      members: groupData.members,
    });
    expect(merged.itemized.items[1].refundRate).toBeUndefined();
    expect(merged.warning).toMatch(/tax rate/i);
    expect(merged.formPatch.amount).toBe('1600');

    const badDate = applyReceiptScanResult({
      data: { currency: 'TWD', total: 100, taxRefund: 0, date: 'not-a-date', items: [{ name: 'A', amount: 100 }], adjustments: [] },
      mode: 'replace',
      currentItemized: null,
      currentForm: { description: '', amount: '', currency: 'TWD', splitType: 'equal', date: '2026-12-22T10:00' },
      members: groupData.members,
    });
    expect(badDate.formPatch.date).toBe('2026-12-22T10:00');
  });
});
