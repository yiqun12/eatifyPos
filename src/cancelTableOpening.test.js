import { getDocFromCache, writeBatch } from 'firebase/firestore';

global.crypto = require('crypto').webcrypto;
const { cancelTableOpening } = require('./cancelTableOpening');

jest.mock('firebase/firestore', () => ({
  doc: (...parts) => parts.join('/'), serverTimestamp: () => 'pending',
  writeBatch: jest.fn(), getDocFromCache: jest.fn()
}));

const timer = { id: 'pool', count: 'one', quantity: 1, isTableItem: true,
  itemTotalPrice: 6, posTimer: { timerSetAt: 1000 } };
const other = { ...timer, count: 'two' };
const tea = { id: 'tea', count: 'tea', quantity: 1, itemTotalPrice: 3 };
const cancel = () => cancelTableOpening('db', 'user', 'shop', 'A', timer, rows => rows);
const set = jest.fn();
const commit = jest.fn();

beforeEach(() => {
  localStorage.clear();
  commit.mockImplementation(() => new Promise(() => {}));
  localStorage.setItem('shop-A', JSON.stringify([timer, other, tea]));
  localStorage.setItem('shop-A-isSent', JSON.stringify([timer, other]));
  getDocFromCache.mockResolvedValue(null);
  writeBatch.mockReturnValue({ set, commit });
});

test('deleting an open session cancels it once while offline and leaves new drinks unsent', async () => {
  await Promise.all([cancel(), cancel()]);
  expect(commit).toHaveBeenCalledTimes(1);
  expect(set).toHaveBeenCalledTimes(3);
  expect(set.mock.calls[0][0]).toContain('/DeletedSendToKitchen/');
  expect(set.mock.calls[0][1]).toMatchObject({ selectedTable: 'A', data: [timer] });
  expect(JSON.parse(localStorage.getItem('shop-A-isSent'))).toEqual([other]);
  expect(JSON.parse(localStorage.getItem('shop-A'))).toEqual([other, tea]);
});

test('an opening absent from the Firestore kitchen record is removed without a ticket', async () => {
  getDocFromCache.mockResolvedValue({ exists: () => true, data: () => ({ product: '[]' }) });
  await cancel();
  expect(set).toHaveBeenCalledTimes(1);
  expect(set.mock.calls[0][0]).toMatch(/\/Table\/shop-A$/);
  expect(JSON.parse(set.mock.calls[0][1].product)).toEqual([other, tea]);
});

test('a session ended during the lookup is left in the cart', async () => {
  const result = cancel();
  const settled = JSON.stringify([{ ...timer, posTimer: null }]);
  localStorage.setItem('shop-A', settled);
  await result;
  expect(commit).not.toHaveBeenCalled();
  expect(localStorage.getItem('shop-A')).toBe(settled);
});
