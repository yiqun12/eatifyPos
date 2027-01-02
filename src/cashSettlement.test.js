/** @jest-environment node */
import { getDoc, getDocFromCache, runTransaction, waitForPendingWrites, writeBatch } from 'firebase/firestore';
global.crypto = require('crypto').webcrypto;
const { settleCash, resumeCash } = require('./cashSettlement');
import { keepOrder, currentOrder } from './serviceOrders';

jest.mock('firebase/firestore', () => ({
  collection: (parent, id) => ({ parent, id }),
  doc: (base, name, id) => ({
    path: name + '/' + id, id: id || 'auto', parent: name ? { parent: base, id: name } : base
  }),
  arrayUnion: id => [id], writeBatch: jest.fn(), getDocFromCache: jest.fn(), getDoc: jest.fn(),
  runTransaction: jest.fn(), waitForPendingWrites: jest.fn()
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

describe('online final cash settlement', () => {
  let tx;
  beforeEach(() => {
    Object.defineProperty(global, 'navigator', { configurable: true, value: { onLine: true } });
    getDoc.mockResolvedValue({ metadata: { fromCache: false } });
    tx = { get: jest.fn().mockResolvedValue({ data: () => ({ product, posOrder: order, state: "Open" }) }), set: jest.fn() };
    runTransaction.mockImplementation((db, body) => body(tx));
  });

  test('double tap commits payment, table, sent state and summary once', async () => {
    const first = settleCash(store, payment, 'Closed');
    await expect(settleCash(store, payment, 'Closed')).resolves.toBe(false);
    await expect(first).resolves.toBe(true);
    expect(tx.set.mock.calls.map(([ref]) => ref.parent.id)).toEqual([
      'success_payment', 'TableIsSent', 'Table', 'Orders'
    ]);
    expect(tx.set.mock.calls[3][1]).toMatchObject({ id: order.id, state: 'Closed' });
    expect(batch.commit).not.toHaveBeenCalled();
  });

  test.each([
    ['another checkout', { product: '[]' }],
    ['a new party', { product, posOrder: { id: 'next' } }],
    ['remote edit', { product: '[2]', posOrder: order }],
    ['missing table', undefined]
  ])('transaction rejects %s without changing the cart or recording cash', async (_, remote) => {
    tx.get.mockResolvedValue({ data: () => remote });
    await expect(settleCash(store, payment, 'Closed')).resolves.toBe(false);
    expect(tx.set).not.toHaveBeenCalled();
    expect(batch.commit).not.toHaveBeenCalled();
    expect(currentOrder('shop-A')).toEqual(order);
    expect(window.alert).toHaveBeenCalled();
  });

  test('a Firestore retry checks the new state again', async () => {
    const retry = { get: async () => ({ data: () => ({ product: '[]' }) }), set: jest.fn() };
    runTransaction.mockImplementationOnce(async (db, body) => {
      expect(await body(tx)).toBe(true);
      return body(retry);
    });
    await expect(settleCash(store, payment, 'Closed')).resolves.toBe(false);
    expect(retry.set).not.toHaveBeenCalled();
    expect(batch.commit).not.toHaveBeenCalled();
  });

  test('an uncertain commit is never replayed through the offline batch', async () => {
    runTransaction.mockRejectedValueOnce(new Error('connection lost'));
    await expect(settleCash(store, payment, 'Closed')).resolves.toBe(false);
    expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('not confirmed'));
    expect(batch.commit).not.toHaveBeenCalled();
  });

  test('waits for a recent local edit before reading the server table', async () => {
    getDoc.mockResolvedValueOnce({ metadata: { hasPendingWrites: true, fromCache: false } });
    waitForPendingWrites.mockClear();
    await expect(settleCash(store, payment, 'Unpaid')).resolves.toBe(true);
    expect(waitForPendingWrites).toHaveBeenCalledTimes(1);
    expect(tx.set.mock.calls[3][1].state).toBe('Unpaid');
  });
});

describe('reader reservation', () => {
  const { reserveReader, acceptReaderReceipt, pendingMessage } = require('./checkoutGuard');
  const attempt = { id: 'pi_test', readerId: 'reader', partial: false };
  const receipt = { parent: { id: 'success_payment' } };
  let tx, records;
  beforeEach(() => {
    navigator.onLine = true;
    records = {
      Table: { product, posOrder: order, posCartRevision: { writer: 'register', seq: 1 } },
      Orders: { state: 'Open' },
      success_payment: { id: attempt.id, status: 'succeeded' }
    };
    tx = {
      get: async ref => ({ data: () => records[ref.parent.id] }),
      update: jest.fn((ref, fields) => Object.assign(records[ref.parent.id], fields)),
      set: jest.fn((ref, fields) => { records[ref.parent.id] = fields; })
    };
    runTransaction.mockImplementation((db, body) => body(tx));
    getDoc.mockResolvedValue({ metadata: { fromCache: false } });
  });
  const reserve = (fields = {}) => reserveReader(store, 'A', order, product, { ...attempt, ...fields });
  const confirm = pending => acceptReaderReceipt(store, order, pending, receipt);

  test('a second register cannot dispatch another card or collect full or split cash', async () => {
    await reserve();
    localStorage.removeItem('posReader:Orders/opened');
    await expect(reserve({ id: 'other' })).rejects.toThrow(pendingMessage);
    await expect(settleCash(store, payment, 'Closed')).resolves.toBe(false);
    await expect(settleCash(store, payment, null)).resolves.toBe(false);
    expect(tx.set).not.toHaveBeenCalled();
    expect(tx.update).toHaveBeenCalledTimes(1);
  });

  test('an offline register remembers its unresolved card even on a cache fallback', async () => {
    await reserve();
    getDoc.mockResolvedValueOnce({ metadata: { fromCache: true } });
    await expect(settleCash(store, payment, 'Closed')).resolves.toBe(false);
    navigator.onLine = false;
    await expect(settleCash(store, payment, 'Closed')).resolves.toBe(false);
    expect(batch.commit).not.toHaveBeenCalled();
  });

  test('a closed or edited order cannot start a reader', async () => {
    records.Orders.state = 'Closed';
    await expect(reserve()).rejects.toThrow('Table changed');
    records.Orders.state = 'Open';
    records.Table.product = '[2]';
    await expect(reserve()).rejects.toThrow('Table changed');
    expect(tx.update).not.toHaveBeenCalled();
  });

  test.each([{ id: 'other' }, { status: 'processing' }, { status: 'failed' }])(
    'an unconfirmed receipt leaves a reservation intact %p', async fields => {
      const pending = await reserve();
      Object.assign(records.success_payment, fields);
      await expect(confirm(pending)).resolves.toBe('pending');
      expect(records.Orders.pendingCard).toEqual(pending);
      expect(tx.set).not.toHaveBeenCalled();
    });

  test('a late receipt cannot empty an edited table even if the products match again', async () => {
    const pending = await reserve();
    records.Table.posCartRevision.seq++;
    await expect(confirm(pending)).resolves.toBe('review');
    expect(records.Orders.pendingCard).toEqual(pending);
    expect(tx.set).not.toHaveBeenCalled();
  });

  test('duplicate successes close the correct order only once', async () => {
    const pending = await reserve();
    await expect(confirm(pending)).resolves.toBe('accepted');
    await expect(confirm(pending)).resolves.toBe('handled');
    expect(records.Table.product).toBe('[]');
    expect(records.Orders).toMatchObject({ state: 'Closed', pendingCard: null });
    expect(tx.set).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem('posReader:Orders/opened')).toBeNull();
  });

  test('a previous split receipt never unlocks a later card', async () => {
    const pending = await reserve({ partial: true });
    await expect(confirm(pending)).resolves.toBe('accepted');
    expect(records.Table.product).toBe(product);
    expect(records.Orders.pendingCard).toBeNull();
    await reserve({ id: 'next' });
    await expect(confirm(pending)).resolves.toBe('handled');
    expect(records.Orders.pendingCard.id).toBe('next');
    expect(localStorage.getItem('posReader:Orders/opened')).toBe('next');
    expect(tx.set).not.toHaveBeenCalled();
  });
});
