import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { addDoc } from 'firebase/firestore';
import { MyHookProvider } from './myHook';
import Cart from './inStore_shop_cart';

jest.mock('../firebase/index', () => ({ db: {} }));
jest.mock('../context/userContext', () => ({ useUserContext: () => ({ user: { uid: 'test' } }) }));
jest.mock('firebase/firestore', () => ({
  serverTimestamp: () => 'pending',
  getDocFromCache: async () => null,
  writeBatch: () => ({ set: jest.fn(), commit: async () => {} }),
  collection: (...parts) => parts.pop(), query: jest.fn(), onSnapshot: () => () => {},
  setDoc: async () => {}, doc: jest.fn(), addDoc: jest.fn()
}));
jest.mock('../cartRevision', () => ({
  readCart: key => globalThis.localStorage.getItem(key),
  // Update the local order without delivering a snapshot to the component.
  writeCart: async (key, ref, data, write) => {
    globalThis.localStorage.setItem(key, data.product);
    return write(ref, { ...data, posCartRevision: { writer: 'test', seq: 1 } });
  }
}));
jest.mock('axios', () => ({}));
jest.mock('./Hero', () => () => null);
jest.mock('./PaymentRegular', () => () => null);
jest.mock('./dnd_test', () => () => null);

const coffee = { name: 'Coffee', CHI: '咖啡', count: 'c', id: 'a', quantity: 1, itemTotalPrice: 5.5, attributeSelected: {} };
const tea = { name: 'Tea', CHI: '茶', count: 't', id: 'b', quantity: 1, itemTotalPrice: 3, attributeSelected: {} };
const storeRows = rows => localStorage.setItem('shop-A', JSON.stringify(rows));
const payments = () => addDoc.mock.calls.filter(([name]) => name === 'success_payment').map(([, data]) => data);

beforeEach(() => {
  localStorage.clear();
  addDoc.mockResolvedValue({ id: 'test' });
  storeRows([coffee, tea]);
  localStorage.setItem('shop-A-isSent', '[]');
  render(<MyHookProvider><Cart store="shop" selectedTable="A" TaxRate={0} /></MyHookProvider>);
});

test('cash receipt uses the incremented quantity before the local snapshot arrives', async () => {
  fireEvent.click(document.querySelector('.plus-btn'));
  await act(async () => { fireEvent.click(screen.getByText('Cash Pay')); });
  fireEvent.click(screen.getByText(/^Collect \$14.00/));
  expect(payments()).toHaveLength(1);
  const [receipt] = payments();
  expect(receipt.amount_received).toBe(1400);
  expect(receipt.metadata.subtotal).toBe(14);
  expect(JSON.parse(receipt.receiptData)[0]).toMatchObject({ quantity: 2, itemTotalPrice: 11 });
});

test('reads the updated table on open even without a quantity button click', async () => {
  storeRows([tea]);
  await act(async () => { fireEvent.click(screen.getByText('Cash Pay')); });
  fireEvent.click(screen.getByText(/^Collect \$3.00/));
  expect(payments()[0].amount_received).toBe(300);
});

test.each(['regular', 'gratuity'])('%s collection shows the changed due and keeps the cash window open', async mode => {
  const warning = jest.spyOn(window, 'alert').mockImplementation(() => {});
  await act(async () => { fireEvent.click(screen.getByText('Cash Pay')); });
  if (mode === 'gratuity') {
    const input = screen.getByText('Enter the Cash Received').parentElement.querySelector('input');
    fireEvent.change(input, { target: { value: '20' } });
    fireEvent.click(screen.getByText('Calculate Give Back Cash'));
  }
  storeRows([tea]);
  fireEvent.click(screen.getByText(mode === 'regular' ? /^Collect \$8.50/ : /^Collect \$20.00/));
  expect(payments()).toHaveLength(0);
  expect(screen.getByText(/Total changed/)).toBeTruthy();
  expect(screen.getByText(/^Collect \$3.00/)).toBeTruthy();
  if (mode === 'gratuity') {
    expect(screen.getByText('Enter the Cash Received').parentElement.querySelector('input').value).toBe('20');
    expect(screen.getByText(/Give Back Cash:/).textContent).toContain('$17');
  }
  fireEvent.click(screen.getByText(mode === 'regular' ? /^Collect \$3.00/ : /^Collect \$20.00/));
  expect(warning).not.toHaveBeenCalled();
  warning.mockRestore();
  expect(payments()).toHaveLength(1);
  const [receipt] = payments();
  expect(receipt.amount_received).toBe(mode === 'regular' ? 300 : 2000);
  expect(receipt.metadata).toMatchObject({ subtotal: 3, tips: mode === 'regular' ? 0 : 17 });
  expect(JSON.parse(receipt.receiptData)).toMatchObject([{ id: 'b', itemTotalPrice: 3 }]);
});

test('late additions refresh the amount and cannot leave a stale change-as-tip button', async () => {
  await act(async () => { fireEvent.click(screen.getByText('Cash Pay')); });
  const input = screen.getByText('Enter the Cash Received').parentElement.querySelector('input');
  fireEvent.change(input, { target: { value: '10' } });
  fireEvent.click(screen.getByText('Calculate Give Back Cash'));
  storeRows([coffee, tea, coffee]);
  fireEvent.click(screen.getByText(/^Collect \$10.00/));
  expect(payments()).toHaveLength(0);
  expect(screen.queryByText(/^Collect \$10.00/)).toBeNull();
  expect(input.value).toBe('10');
  fireEvent.click(screen.getByText(/^Collect \$14.00/));
  expect(payments()[0].amount_received).toBe(1400);
});

test('a storage update from another tab refreshes the amount before the tap', async () => {
  await act(async () => { fireEvent.click(screen.getByText('Cash Pay')); });
  storeRows([tea]);
  fireEvent(window, new StorageEvent('storage', { key: 'shop-B' }));
  expect(screen.getByText(/^Collect \$8.50/)).toBeTruthy();
  fireEvent(window, new StorageEvent('storage', { key: 'shop-A' }));
  fireEvent.click(screen.getByText(/^Collect \$3.00/));
  expect(payments()[0].amount_received).toBe(300);
});

test('opening a timer while cash is open uses the existing unfinished table warning', async () => {
  await act(async () => { fireEvent.click(screen.getByText('Cash Pay')); });
  const timer = { ...tea, isTableItem: true, posTimer: { timerSetAt: Date.now(), hourlyRate: 3 },
    attributeSelected: { 开台商品: ['开台时间-1'] } };
  storeRows([coffee, timer]);
  fireEvent.click(screen.getByText(/^Collect /));
  expect(screen.getByText('Unfinished Tables Warning')).toBeTruthy();
  expect(payments()).toHaveLength(0);
  expect(JSON.parse(localStorage.getItem('shop-A'))).toEqual([coffee, timer]);
});

test.each(['0', '2.123', ''])('cash input "%s" does not gate the regular Collect button', async value => {
  await act(async () => { fireEvent.click(screen.getByText('Cash Pay')); });
  const input = screen.getByText('Enter the Cash Received').parentElement.querySelector('input');
  fireEvent.change(input, { target: { value } });
  fireEvent.click(screen.getByText(/^Collect /));
  expect(payments()[0].amount_received).toBe(850);
});

test('clearing the table before confirmation still produces no receipt', async () => {
  await act(async () => { fireEvent.click(screen.getByText('Cash Pay')); });
  storeRows([]);
  fireEvent.click(screen.getByText(/^Collect /));
  expect(payments()).toHaveLength(0);
});
