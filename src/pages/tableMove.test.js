import React from 'react';
import { act, render } from '@testing-library/react';
import { writeCart } from '../cartRevision';
import { groupAndSumItems } from '../cartLine';
import { findTableTimer, moveTableTimers } from '../tableTimer';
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
  id: 'clock', count: 'session-1', quantity: 1, subtotal: 6, itemTotalPrice: 6,
  isTableItem: true, attributeSelected: { '开台商品': ['开台时间-123'] }
};
const key = 'activeTimer-shop-A-clock-session-1';
const startKey = 'shop-clock-session-1-isSent_startTime';
const tick = ms => act(() => { jest.advanceTimersByTime(ms); });

beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  localStorage.setItem('shop-A', JSON.stringify([row]));
  localStorage.setItem(startKey, String(Date.now()));
  localStorage.setItem(key, JSON.stringify({
    originalStore: 'shop', originalSelectedTable: 'A', itemSnapshot: row,
    action: 'Auto Checkout', absoluteEndTime: Date.now() + 60000, billingRule: 'exact_minute'
  }));
});
afterEach(() => jest.useRealTimers());

function restore() {
  render(<MyHookProvider><Food store="shop" selectedTable="A" /></MyHookProvider>);
  tick(2500);
}

test('a restored timeout follows repeated moves and leaves the reused table alone', () => {
  restore();
  moveTableTimers('shop', 'A', 'B', [row]);
  moveTableTimers('shop', 'B', 'C', [row]);
  localStorage.setItem('shop-A', JSON.stringify([{ ...row, count: 'new' }]));
  localStorage.setItem('shop-C', JSON.stringify([row]));
  expect(localStorage.getItem(key)).toBeNull();
  expect(findTableTimer('shop', 'A', row).table).toBe('C');
  tick(60000);
  expect(writeCart).toHaveBeenCalledTimes(1);
  expect(writeCart.mock.calls[0][0]).toBe('shop-C');
  expect(JSON.parse(writeCart.mock.calls[0][2].product)[0].itemTotalPrice).toBe(0.1);
  expect(findTableTimer('shop', 'A', row)).toBeNull();
});

test.each([null, 'bad'])('a stale timeout cannot replace an already settled fee (start %p)', start => {
  localStorage.setItem('shop-A', JSON.stringify([{ ...row, subtotal: 4.5, itemTotalPrice: 4.5 }]));
  if (start === null) localStorage.removeItem(startKey);
  else localStorage.setItem(startKey, start);
  tick(61000);
  restore();
  expect(writeCart).not.toHaveBeenCalled();
  expect(localStorage.getItem(key)).toBeNull();
  expect(JSON.parse(localStorage.getItem('shop-A'))[0].itemTotalPrice).toBe(4.5);
});

test('identical products opened together remain separate when their tables merge', () => {
  const other = { ...row, count: 'session-2' };
  expect(groupAndSumItems([row, other])).toEqual([row, other]);
  expect(findTableTimer('shop', 'B', other)).toBeNull();
  expect(findTableTimer('shop', 'B', row).key).toBe(key);
  expect(findTableTimer('other', 'B', row)).toBeNull();
});
