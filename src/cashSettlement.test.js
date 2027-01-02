/** @jest-environment node */
import { getDocFromCache, writeBatch } from 'firebase/firestore';
global.crypto = require('crypto').webcrypto;
const { settleCash, resumeCash } = require('./cashSettlement');
import { keepOrder, currentOrder } from './serviceOrders';

jest.mock('firebase/firestore', () => ({
  collection: (parent, id) => ({ parent, id }),
  doc: (base, name, id) => ({
    id: id || 'auto', parent: name ? { parent: base, id: name } : base
  }),
  writeBatch: jest.fn(), getDocFromCache: jest.fn()
}));

const store = { id: 'shop', path: 'shops/shop', parent: { parent: { id: 'u' } } };
const order = { id: 'opened', localNumber: 'LTEST', openedAt: '2027-01-02-12-00-00-00', day: '2027-01-01' };
const payment = { powerBy: 'Paid by Cash', tableNum: 'A', posOrder: order,
  dateTime: '2027-01-02-13-00-00-00', store: 'shop', uid: 'u' };
const marker = 'posCheckout:shops/shop/payment-id';
const product = '[{"quantity":1}]';
const storage = () => Object.create({
  getItem(k) { return this[k] || null; },
  setItem(k,v) { this[k] = v; },
  removeItem(k) { delete this[k]; }
});
let batch;
beforeEach(() => {
  global.window = { alert: jest.fn() };
  global.localStorage = storage();
  global.sessionStorage = storage();
  Object.defineProperty(global, 'navigator', { configurable: true, value: { onLine: false } });
  localStorage.setItem('shop-A', product);
  keepOrder('shop-A', order);
  sessionStorage.setItem(marker, JSON.stringify({ product, payment, close:'Closed', savedAt:Date.now() }));
  batch = { set: jest.fn(), commit: jest.fn(() => new Promise(() => {})) };
  writeBatch.mockReturnValue(batch);
  getDocFromCache.mockReset();
});

test('cash, empty cart, empty kitchen and order closure share one commit', async () => {
  getDocFromCache.mockResolvedValue({ exists: () => true });
  settleCash(store, payment, 'Closed');
  expect(batch.set.mock.calls.map(([ref]) => ref.parent.id)).toEqual([
    'success_payment', 'TableIsSent', 'Table', 'Orders'
  ]);
  expect(batch.set.mock.calls[3][1]).toMatchObject({...order, tableNum:'A', state:'Closed', closedAt:payment.dateTime});
  expect(batch.commit).toHaveBeenCalledTimes(1);
  expect(currentOrder('shop-A')).toBeNull();
  await Promise.resolve();
  expect(sessionStorage.getItem('posCheckout:shops/shop/auto')).toBeNull();
});

test.each(['interrupted','already written','new party','different cart'])('reload after %s', async mode => {
  const table = { posOrder: mode === 'new party' ? { id:'next' } : order,
    product: mode === 'different cart' ? '[2]' : product };
  getDocFromCache.mockResolvedValueOnce({ data:()=>table })
    .mockResolvedValue({ exists:()=>mode === 'already written' });
  await resumeCash(store);
  if (mode === 'interrupted') {
    expect(batch.set.mock.calls[0][0].id).toBe('payment-id');
    expect(batch.set.mock.calls[0][1]).toEqual(payment);
    expect(batch.commit).toHaveBeenCalledTimes(1);
  } else {
    expect(batch.commit).not.toHaveBeenCalled();
    if (mode === 'already written') expect(sessionStorage.getItem(marker)).toBeNull();
    else expect(window.alert).toHaveBeenCalled();
  }
});

test('denied checkout without a cached document restores the open ticket and items', async () => {
  const { commitCarts, readCart } = require('./cartRevision');
  batch.commit.mockRejectedValueOnce(new Error('denied'));
  getDocFromCache.mockRejectedValueOnce(new Error('no cache'));
  const pending = commitCarts(store, payment.dateTime, [
    { key:'shop-A', product:'[]', sent:'[]', action:{close:'Closed'} }
  ]);
  expect(currentOrder('shop-A')).toBeNull();
  await expect(pending).rejects.toThrow('denied');
  expect(currentOrder('shop-A')).toEqual(order);
  expect(readCart('shop-A')).toBe(product);
});
