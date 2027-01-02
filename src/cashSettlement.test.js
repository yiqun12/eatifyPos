/** @jest-environment node */
import { getDoc, getDocFromCache, runTransaction, writeBatch } from 'firebase/firestore';
global.crypto = require('crypto').webcrypto;
const { settleCash, resumeCash } = require('./cashSettlement');
import { keepOrder, currentOrder } from './serviceOrders';

jest.mock('firebase/firestore', () => ({
  collection: (parent, id) => ({ parent, id }),
  doc: (base, name, id) => ({
    id: id || 'auto', parent: name ? { parent: base, id: name } : base
  }),
  writeBatch: jest.fn(), getDocFromCache: jest.fn(), getDoc: jest.fn(), runTransaction: jest.fn()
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
  getDoc.mockResolvedValue({ metadata: { fromCache: true } });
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

test.each([true, false])('a full browser exit retains the original payment ID, online=%s', async online => {
  navigator.onLine = online;
  sessionStorage.removeItem(marker);
  getDocFromCache.mockResolvedValueOnce({ exists: () => false });
  settleCash(store, payment, 'Closed');
  const name = 'posCheckout:shops/shop/auto';
  expect(JSON.parse(localStorage.getItem(name))).toMatchObject({ payment, close: 'Closed', product });
  const copy = localStorage.getItem(name);
  global.localStorage = storage();
  global.sessionStorage = storage();
  localStorage.setItem(name, copy);
  getDocFromCache.mockResolvedValueOnce({ data: () => ({ product, posOrder: order }) })
    .mockResolvedValueOnce({ exists: () => false }).mockResolvedValue({ exists: () => true });
  batch.set.mockClear();
  await Promise.all([resumeCash(store), resumeCash(store)]);
  expect(batch.set.mock.calls.map(([ref]) => ref.parent.id)).toEqual(['success_payment', 'TableIsSent', 'Table', 'Orders']);
  expect(batch.set.mock.calls[0][0].id).toBe('auto');
  expect(localStorage.getItem(name)).toBeNull();
});

test.each([
  [5, 'Closed'], [1440, 'Closed'], [1440, 'Unpaid'], [10080, 'Unpaid']
])('recover a matching %i-minute-old %s checkout exactly once', async (minutes, close) => {
  sessionStorage.removeItem(marker);
  const original = { ...payment, powerBy: close === 'Unpaid' ? 'Unpaid' : payment.powerBy };
  localStorage.setItem(marker, JSON.stringify({
    product, payment: original, close, savedAt: Date.now() - minutes * 60000
  }));
  getDocFromCache.mockResolvedValueOnce({ data: () => ({ product, posOrder: order }) })
    .mockResolvedValueOnce({ exists: () => false }).mockResolvedValue({ exists: () => true });
  await resumeCash(store);
  await resumeCash(store);
  expect(batch.commit).toHaveBeenCalledTimes(1);
  expect(batch.set.mock.calls[0][0].id).toBe('payment-id');
  expect(batch.set.mock.calls[0][1]).toEqual(original);
  expect(batch.set.mock.calls[3][1]).toMatchObject({ state: close, closedAt: original.dateTime });
  expect(localStorage.getItem(marker)).toBeNull();
});

test.each(['invalid timestamp','different owner','card','local replacement','other store'])('never replay a checkout with %s', async mode => {
  const backup = JSON.parse(sessionStorage.getItem(marker));
  sessionStorage.removeItem(marker);
  if (mode === 'invalid timestamp') backup.savedAt = null;
  if (mode === 'different owner') backup.payment.uid = 'other';
  if (mode === 'other store') backup.payment.store = 'other';
  if (mode === 'card') backup.payment.powerBy = 'POS Machine';
  if (mode === 'local replacement') keepOrder('shop-A', { id:'other' });
  localStorage.setItem(marker, JSON.stringify(backup));
  getDocFromCache.mockResolvedValueOnce({ data: () => ({ product, posOrder:order }) })
    .mockResolvedValue({ exists: () => false });
  await resumeCash(store);
  expect(batch.commit).not.toHaveBeenCalled();
  expect(window.alert).toHaveBeenCalled();
});

test.each(['original', 'changed', 'saved', 'card pending', 'closed'])('online recovery rechecks %s in a transaction', async mode => {
  navigator.onLine = true;
  const interrupted = JSON.parse(sessionStorage.getItem(marker));
  interrupted.savedAt -= 86400000;
  sessionStorage.setItem(marker, JSON.stringify(interrupted));
  const table = { product, posOrder: order };
  getDocFromCache.mockResolvedValueOnce({ data: () => table }).mockResolvedValue({ exists: () => false });
  getDoc.mockResolvedValue({ metadata: { fromCache: false } });
  const tx = {
    set: jest.fn(), update: jest.fn(),
    get: async ref => ({
      exists: () => mode === 'saved',
      data: () => ref.parent.id === 'Table' ? { ...table, product: mode === 'changed' ? '[2]' : product }
        : { state: mode === 'closed' ? 'Closed' : 'Open', pendingCard: mode === 'card pending', tableNum: 'A' }
    })
  };
  runTransaction.mockImplementation((db, callback) => callback(tx));
  await resumeCash(store);
  expect(batch.commit).not.toHaveBeenCalled();
  if (mode === 'original') {
    expect(tx.set.mock.calls[0][0].id).toBe('payment-id');
    expect(tx.set).toHaveBeenCalledTimes(3);
    expect(tx.update).toHaveBeenCalledWith(expect.anything(), { state: 'Closed', closedAt: payment.dateTime });
  } else expect(tx.set).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(marker) === null).toBe(['original', 'saved'].includes(mode));
});

describe('saving a full checkout on a disconnected register', () => {
  const journal = require('./checkoutJournal');
  const full = { ...payment, fullCheckout: true };

  beforeEach(() => {
    Object.defineProperty(global, 'navigator', { configurable: true, value: { onLine: false } });
    getDocFromCache.mockResolvedValue({ exists: () => false });
  });
  afterEach(() => jest.restoreAllMocks());

  test('the cart stays open until durable storage acknowledges the same receipt', async () => {
    let finish;
    const save = jest.spyOn(journal, 'journalCheckout').mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const pending = settleCash(store, full, 'Closed');
    expect(save).toHaveBeenCalledTimes(1);
    expect(JSON.parse(save.mock.calls[0][1]).payment).toMatchObject(full);
    expect(batch.commit).not.toHaveBeenCalled();
    expect(localStorage.getItem('shop-A')).toBe(product);
    await expect(settleCash(store, full, 'Closed')).resolves.toBe(false);
    finish();
    await expect(pending).resolves.toBe(true);
    expect(batch.commit).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toBe('posCheckout:shops/shop/' + batch.set.mock.calls[0][0].id);
  });

  test('an edit during storage cannot clear the revised cart', async () => {
    let finish;
    jest.spyOn(journal, 'journalCheckout').mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const pending = settleCash(store, full, 'Closed');
    keepOrder('shop-A', { ...order, id: 'next' });
    finish();
    await expect(pending).resolves.toBe(false);
    expect(batch.commit).not.toHaveBeenCalled();
    expect(window.alert).toHaveBeenCalled();
  });

  test('a failed local transaction cannot report success or clear the table', async () => {
    jest.spyOn(journal, 'journalCheckout').mockRejectedValue(new Error('disk full'));
    await expect(settleCash(store, full, 'Closed')).resolves.toBe(false);
    expect(batch.commit).not.toHaveBeenCalled();
    expect(currentOrder('shop-A').id).toBe(order.id);
    expect(window.alert).toHaveBeenCalled();
  });
});
