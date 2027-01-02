/** @jest-environment node */
jest.mock('firebase/firestore', () => ({
  doc: (...parts) => parts.join('/'), writeBatch: jest.fn(), getDocFromCache: jest.fn()
}));

const original = '[{"id":"coffee","quantity":1}]';
beforeEach(() => {
  jest.resetModules();
  const cache = new Map([['shop-A', original], ['shop-A-isSent', original]]);
  global.crypto = require('crypto').webcrypto;
  global.window = { alert: jest.fn() };
  global.localStorage = {
    getItem: key => cache.get(key) ?? null,
    setItem: (key, value) => cache.set(key, value),
    removeItem: key => cache.delete(key)
  };
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

function setup() {
  const { clearPaidTable } = require('./clearPaidTable');
  const { readCart, writeCart } = require('./cartRevision');
  const { writeBatch } = require('firebase/firestore');
  let finish, reject;
  const pending = new Promise((resolve, fail) => { finish = resolve; reject = fail; });
  const batch = { set: jest.fn(), commit: jest.fn(() => pending) };
  writeBatch.mockReturnValue(batch);
  const result = clearPaidTable('db', 'user', 'shop', 'A');
  return { batch, finish, reject, result, readCart, writeCart };
}

test('one batch clears both records immediately offline, even with a stale empty local history', async () => {
  localStorage.setItem('shop-A-isSent', '[]');
  const { batch, finish, result, readCart } = setup();
  expect(batch.set).toHaveBeenCalledTimes(2);
  expect(batch.commit).toHaveBeenCalledTimes(1);
  const [[cart, order], [sent, kitchen]] = batch.set.mock.calls;
  expect(cart).toMatch(/\/Table\/shop-A$/);
  expect(sent).toMatch(/\/TableIsSent\/shop-A-isSent$/);
  expect(order.product).toBe('[]');
  expect(kitchen).toEqual({ product: '[]', date: order.date,
    kitchenRevision: order.posCartRevision.writer + ':' + order.posCartRevision.seq });
  expect(readCart('shop-A')).toBe('[]');
  expect(localStorage.getItem('shop-A-isSent')).toBe('[]');
  finish();
  await result;
});

test('a rejected clear restores both local records', async () => {
  const { reject, result, readCart } = setup();
  reject(new Error('denied'));
  await expect(result).rejects.toThrow('denied');
  expect(readCart('shop-A')).toBe(original);
  expect(localStorage.getItem('shop-A-isSent')).toBe(original);
});

test('a rejected clear cannot replace a newer order and its ticket', async () => {
  const { reject, result, readCart, writeCart } = setup();
  const next = '[{"id":"milk","quantity":1}]';
  await writeCart('shop-A', 'ref', { product: next }, async () => {});
  localStorage.setItem('shop-A-isSent', next);
  reject(new Error('denied'));
  await expect(result).rejects.toThrow('denied');
  expect(readCart('shop-A')).toBe(next);
  expect(localStorage.getItem('shop-A-isSent')).toBe(next);
});
