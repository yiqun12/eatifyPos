import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MyHookProvider } from './myHook';
import Cart from './inStore_shop_cart';

jest.mock('../firebase/index', () => ({ db: {} }));
jest.mock('../context/userContext', () => ({ useUserContext: () => ({ user: { uid: 'test' } }) }));
jest.mock('firebase/firestore', () => ({
  collection: jest.fn(), query: jest.fn(), onSnapshot: () => () => {},
  setDoc: async () => {}, doc: jest.fn(), addDoc: async () => ({ id: 'test' })
}));
jest.mock('../cartRevision', () => ({ readCart: key => globalThis.localStorage.getItem(key) }));
jest.mock('axios', () => ({}));
jest.mock('./Hero', () => () => null);
jest.mock('./PaymentRegular', () => () => null);
jest.mock('./dnd_test', () => () => null);

test('recheck exact cash after a tip, and allow collection once the difference is paid', () => {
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
  expect(screen.getByText(/^Collect /).disabled).toBe(true);
  fireEvent.change(input, { target: { value: '16.20' } });
  expect(screen.getByText(/^Collect /).disabled).toBe(false);
});
