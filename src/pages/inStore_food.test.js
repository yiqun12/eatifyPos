import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { writeCart } from '../cartRevision';
import { MyHookProvider } from './myHook';
import Food from './inStore_food';

jest.mock('react-lazy-load', () => ({ children }) => children);
jest.mock('../firebase/index', () => ({ db: {} }));
jest.mock('../context/userContext', () => ({ useUserContext: () => ({ user: { uid: 'test' } }) }));
jest.mock('firebase/firestore', () => ({ doc: jest.fn(), onSnapshot: () => () => {} }));
jest.mock('../cartRevision', () => ({
  readCart: key => globalThis.localStorage.getItem(key),
  writeCart: jest.fn(),
  cacheCart: jest.fn()
}));

const row = {
  id: 'coffee', name: 'Coffee', CHI: '咖啡', count: 'row1', quantity: 2,
  subtotal: 5.5, itemTotalPrice: 13.5, attributeSelected: { Size: 'Large' },
  attributesArr: { Size: { isSingleSelected: true, variations: [
    { type: 'Large', price: 1.25 }, { type: 'Small', price: 0 }
  ] } }
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('shop-A', JSON.stringify([row]));
  render(<MyHookProvider><Food store="shop" selectedTable="A" OpenChangeAttributeModal={row}
    setOpenChangeAttributeModal={() => {}} /></MyHookProvider>);
});

test('opening, changing and abandoning options never puts a draft in the table', () => {
  fireEvent.click(screen.getByText('Small'));
  expect(writeCart).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem('shop-A'))).toEqual([row]);
  fireEvent.click(screen.getByText('Cancel'));
  expect(writeCart).not.toHaveBeenCalled();
});

test('confirm updates the original row once and keeps other orders', () => {
  fireEvent.click(screen.getByText('Small'));
  const other = { ...row, count: 'other' };
  localStorage.setItem('shop-A', JSON.stringify([row, other]));
  fireEvent.click(screen.getByText('Confirm'));
  expect(writeCart).toHaveBeenCalledTimes(1);
  expect(JSON.parse(writeCart.mock.calls[0][2].product)).toEqual([
    expect.objectContaining({ count: 'row1', quantity: 2, itemTotalPrice: 11 }), other
  ]);
});

test('an item removed during editing is not restored on confirm', () => {
  const alert = jest.spyOn(window, 'alert').mockImplementation(() => {});
  localStorage.setItem('shop-A', '[]');
  fireEvent.click(screen.getByText('Confirm'));
  expect(alert).not.toHaveBeenCalled();
  expect(writeCart).not.toHaveBeenCalled();
  alert.mockRestore();
});

test('confirming an option after a quantity change uses the latest count', () => {
  fireEvent.click(screen.getByText('Small'));
  localStorage.setItem('shop-A', JSON.stringify([{ ...row, quantity: 3, itemTotalPrice: 20.25 }]));
  fireEvent.click(screen.getByText('Confirm'));
  expect(JSON.parse(writeCart.mock.calls[0][2].product)[0]).toMatchObject({
    quantity: 3, itemTotalPrice: 16.5, attributeSelected: { Size: 'Small' }
  });
});
