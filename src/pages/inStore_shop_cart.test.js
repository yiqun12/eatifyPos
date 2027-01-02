import { LanguageProvider, LanguageSelector } from '../Language';
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { addDoc, setDoc } from 'firebase/firestore';
import { writeCart } from '../cartRevision';
import { MyHookProvider } from './myHook';
import Cart from './inStore_shop_cart';

jest.mock('../firebase/index', () => ({ db: {} }));
jest.mock('../context/userContext', () => ({ useUserContext: () => ({ user: { uid: 'test' } }) }));
jest.mock('firebase/firestore', () => ({
  collection: (...parts) => ({ id: parts.pop() }), query: jest.fn(), onSnapshot: () => () => {},
  setDoc: jest.fn(), doc: (...parts) => parts.length === 1 ? { parent: parts[0], id: 'auto' } : { id: parts.pop() }, addDoc: jest.fn()
}));
const mockCashSet = jest.fn();
jest.mock('../cartRevision', () => ({
  readCart: key => globalThis.localStorage.getItem(key),
  writeCart: jest.fn(),
  commitCarts: async (store, date, changes, addWrites) => {
    addWrites({ set: mockCashSet });
    for (const { key, product } of changes) globalThis.localStorage.setItem(key, product);
  }
}));
jest.mock('axios', () => ({}));
jest.mock('./Hero', () => () => null);
jest.mock('./PaymentRegular', () => () => null);
jest.mock('./dnd_test', () => () => null);

beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
  addDoc.mockResolvedValue({ id: 'test' });
});

test('exact tender shows zero change and adding a tip never disables collection', () => {
  localStorage.setItem('shop-A', JSON.stringify([{
    name: 'Tea', CHI: '茶', quantity: 2, itemTotalPrice: 13.5, attributeSelected: {}
  }]));
  localStorage.setItem('shop-A-isSent', '[]');
  render(<MyHookProvider><Cart store="shop" selectedTable="A" TaxRate={0} /></MyHookProvider>);
  fireEvent.click(screen.getByText('Cash Pay'));
  const input = screen.getByText('Enter the Cash Received').parentElement.querySelector('input');
  fireEvent.change(input, { target: { value: '13.50' } });
  fireEvent.click(screen.getByText('Calculate Give Back Cash'));
  expect(screen.getByText(/Give Back Cash:/).textContent).toContain('$0');
  fireEvent.click(screen.getByText('20%'));
  expect(screen.queryByText(/Give Back Cash:/)).toBeNull();
  expect(screen.getByText(/^Collect /).disabled).toBe(false);
  fireEvent.change(input, { target: { value: '3.261' } });
  expect(screen.getByText(/^Collect /).disabled).toBe(false);
});

function renderOrder() {
  const cart = JSON.stringify([{
    id: 'tea', count: 'one', name: 'Tea', CHI: '茶', quantity: 1, subtotal: 10, itemTotalPrice: 10, attributeSelected: {}
  }]);
  localStorage.setItem('shop-A', cart);
  localStorage.setItem('shop-A-isSent', cart);
  return render(<MyHookProvider><Cart store="shop" selectedTable="A" TaxRate={10} /></MyHookProvider>);
}

afterEach(() => jest.useRealTimers());

test('only a deliberate unpaid confirmation sends the order and clears the table', () => {
  jest.useFakeTimers();
  const { container } = renderOrder();
  const dialog = container.querySelector('dialog');
  // jsdom does not implement the native modal methods.
  dialog.showModal = () => dialog.setAttribute('open', '');
  dialog.close = () => dialog.removeAttribute('open');
  fireEvent.click(screen.getByText('Mark as Unpaid'));
  expect(dialog.hasAttribute('open')).toBe(true);
  expect(dialog.textContent).toContain('Table: A');
  expect(dialog.textContent).toContain('Total: $11.00');
  fireEvent.click(screen.getByText('Cancel'));
  expect(dialog.hasAttribute('open')).toBe(false);
  expect(localStorage.getItem('shop-A-isSent_startTime')).toBeNull();
  expect(addDoc).not.toHaveBeenCalled();
  expect(mockCashSet).not.toHaveBeenCalled();
  expect(setDoc).not.toHaveBeenCalled();
  expect(writeCart).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText('Mark as Unpaid'));
  const confirm = screen.getByText('Confirm Unpaid');
  fireEvent.click(confirm);
  expect(confirm.disabled).toBe(true);
  expect(addDoc).not.toHaveBeenCalled();
  expect(mockCashSet).not.toHaveBeenCalled();
  act(() => { jest.advanceTimersByTime(450); });
  fireEvent.click(confirm);
  expect(dialog.hasAttribute('open')).toBe(false);
  expect(mockCashSet).toHaveBeenCalledTimes(1);
  expect(mockCashSet.mock.calls[0][1]).toMatchObject({ powerBy: 'Unpaid', tableNum: 'A', amount: 1100 });
  expect(localStorage.getItem('shop-A')).toBe('[]');
});

test.each([
  ['shop-A', '[]'],
  ['posOrder:shop-A', JSON.stringify({ id: 'next-order' })]
])('unpaid confirmation rejects a stale table after %s changes', (key, value) => {
  jest.useFakeTimers();
  const alert = jest.spyOn(window, 'alert').mockImplementation(() => {});
  const { container } = renderOrder();
  const dialog = container.querySelector('dialog');
  dialog.showModal = () => dialog.setAttribute('open', '');
  dialog.close = () => dialog.removeAttribute('open');
  fireEvent.click(screen.getByText('Mark as Unpaid'));
  act(() => { jest.advanceTimersByTime(450); });
  localStorage.setItem(key, value);
  fireEvent.click(screen.getByText('Confirm Unpaid'));
  expect(alert).toHaveBeenCalledWith(expect.stringContaining('Table changed'));
  alert.mockRestore();
  expect(mockCashSet).not.toHaveBeenCalled();
  expect(addDoc).not.toHaveBeenCalled();
  expect(setDoc).not.toHaveBeenCalled();
  expect(writeCart).not.toHaveBeenCalled();
  expect(localStorage.getItem(key)).toBe(value);
});

test('Edit Total beside the total opens the existing price editor', () => {
  renderOrder();
  const edit = screen.getByRole('button', { name: 'Edit Total' });
  expect(edit.parentElement.textContent).toContain('Total: $11.00');
  fireEvent.click(edit);
  expect(screen.getByPlaceholderText('Enter new total price').value).toBe('10.00');
});

const timedItem = {
  id: 'desk', count: 'one', name: 'Desk', CHI: '台费', quantity: 1, subtotal: 6, itemTotalPrice: 6,
  isTableItem: true, attributeSelected: { '开台商品': ['开台时间-1000'] },
  posTimer: { timerSetAt: 1000, hourlyRate: 6 }
};

test('Edit Total waits for the last timer and keeps the payment warning separate', () => {
  const ended = { ...timedItem, count: 'two', posTimer: null };
  localStorage.setItem('shop-A', JSON.stringify([ended, timedItem]));
  localStorage.setItem('shop-A-isSent', '[]');
  render(<MyHookProvider><Cart store="shop" selectedTable="A" TaxRate={0} /></MyHookProvider>);
  fireEvent.click(screen.getByText('Edit Total'));
  expect(screen.getByText(/before editing the total/)).toBeTruthy();
  expect(screen.queryByPlaceholderText('Enter new total price')).toBeNull();
  fireEvent.click(screen.getByText('OK'));
  fireEvent.click(screen.getByText('Cash Pay'));
  expect(screen.getByText(/before payment/)).toBeTruthy();
  fireEvent.click(screen.getByText('OK'));
  localStorage.setItem('shop-A', JSON.stringify([ended, { ...timedItem, posTimer: null }]));
  fireEvent(window, new CustomEvent('cartUpdated', { detail: { store: 'shop', selectedTable: 'A' } }));
  fireEvent.click(screen.getByText('Edit Total'));
  expect(screen.getByPlaceholderText('Enter new total price').value).toBe('12.00');
});

test.each(['Adjust Total', '$20'])('%s rechecks the current cart before changing the price', button => {
  renderOrder();
  fireEvent.click(screen.getByText('Edit Total'));
  fireEvent.change(screen.getByPlaceholderText('Enter new total price'), { target: { value: '20' } });
  // Another register started a timer before React re-rendered the cart.
  localStorage.setItem('shop-A', JSON.stringify([timedItem]));
  fireEvent.click(screen.getByRole('button', { name: button }));
  expect(screen.getByText(/before editing the total/)).toBeTruthy();
  expect(screen.queryByPlaceholderText('Enter new total price')).toBeNull();
  expect(writeCart).not.toHaveBeenCalled();
  expect(addDoc).not.toHaveBeenCalled();
});

test('switching languages inside cash checkout preserves tender, change and cart', () => {
  const cart = JSON.stringify([{name: 'Tea', quantity: 2, itemTotalPrice: 13.5, attributeSelected: {}}]);
  localStorage.setItem('shop-A', cart);
  localStorage.setItem('shop-A-isSent', '[]');
  render(<LanguageProvider><LanguageSelector /><MyHookProvider>
    <Cart store="shop" selectedTable="A" TaxRate={0} />
  </MyHookProvider></LanguageProvider>);
  const picker = screen.getByLabelText('Language / 语言');
  fireEvent.change(picker, { target: { value: 'zh' } });
  expect(addDoc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('现金支付'));
  // Count kitchen events independently of how the document ID is generated.
  const kitchenWrites = () => [...addDoc.mock.calls, ...setDoc.mock.calls]
    .filter(([ref]) => (ref.parent || ref).id === 'SendToKitchen')
    .map(([, payload]) => payload);
  expect(kitchenWrites()).toEqual([expect.objectContaining({ selectedTable: 'A', data: JSON.parse(cart) })]);
  const input = screen.getByText('输入收到的现金').parentElement.querySelector('input');
  fireEvent.change(input, { target: { value: '20' } });
  fireEvent.click(screen.getByText('计算返还现金'));
  expect(screen.getByText(/返还现金:/).textContent).toContain('$6.5');
  fireEvent.change(picker, { target: { value: 'en' } });
  expect(input.value).toBe('20');
  expect(screen.getByText(/Give Back Cash:/).textContent).toContain('$6.5');
  expect(localStorage.getItem('shop-A')).toBe(cart);
  fireEvent.change(picker, { target: { value: 'auto' } });
  expect(kitchenWrites()).toHaveLength(1);
});

test.each([
  ['加价！', 'en', 'Edit Total', 'Enter new total price', 'Adjust Total'],
  ['Surcharge!', 'zh', '改价', '输入新的总价', '全桌改价'],
])('reopening a cart with a saved %s in another language keeps one surcharge', (name, lang, edit, placeholder, confirm) => {
  const item = { id: 'tea', name: 'Tea', quantity: 1, itemTotalPrice: 10, attributeSelected: {} };
  const fee = { ...item, id: 'SURCHARGE_ITEM', name, itemTotalPrice: 2 };
  localStorage.setItem('shop-A', JSON.stringify([item, fee]));
  localStorage.setItem('shop-A-isSent', '[]');
  render(<LanguageProvider><LanguageSelector /><MyHookProvider>
    <Cart store="shop" selectedTable="A" TaxRate={0} />
  </MyHookProvider></LanguageProvider>);
  fireEvent.change(screen.getByLabelText('Language / 语言'), { target: { value: lang } });
  fireEvent.click(screen.getByText(edit));
  expect(screen.getByPlaceholderText(placeholder).value).toBe('12.00');
  fireEvent.click(screen.getByRole('button', { name: confirm }));
  const saved = JSON.parse(writeCart.mock.calls.at(-1)[2].product);
  expect(saved).toEqual([item, expect.objectContaining({ id: 'SURCHARGE_ITEM', itemTotalPrice: 2 })]);
});
