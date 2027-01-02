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
  const { reserveReader, acceptReaderReceipt } = require('./checkoutGuard');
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
  const reserve = (fields = {}, replaceId) => reserveReader(store, 'A', order, product, { ...attempt, ...fields }, replaceId);
  const confirm = pending => acceptReaderReceipt(store, order, pending, receipt);

  test('a deliberate retry replaces only the displayed attempt and ignores the old receipt', async () => {
    const old = await reserve();
    await expect(reserve({ id: 'accidental' })).rejects.toThrow('Payment changed');
    const next = await reserve({ id: 'new' }, old.id);
    await expect(reserve({ id: 'concurrent' }, old.id)).rejects.toThrow('Payment changed');
    await expect(confirm(old)).resolves.toBe('handled');
    expect(records.Orders.pendingCard.id).toBe('new');
    expect(records.Table.product).toBe(product);
    records.success_payment.id = next.id;
    await expect(confirm(next)).resolves.toBe('accepted');
    expect(records.Orders.state).toBe('Closed');
  });

  test.each(['Closed', null])('cash can replace a pending card, close=%s', async close => {
    const old = await reserve();
    await expect(settleCash(store, payment, close)).resolves.toBe(true);
    expect(records.Orders.pendingCard).toBeNull();
    expect(localStorage.getItem('posReader:Orders/opened')).toBeNull();
    expect(records.Table.product).toBe(close ? '[]' : product);
    await expect(confirm(old)).resolves.toBe('handled');
    expect(records.success_payment.powerBy).toBe('Paid by Cash');
  });

  test.each([true, false])('cash fallback after a pending card, navigator.onLine=%s', async online => {
    await reserve();
    navigator.onLine = online;
    getDocFromCache.mockResolvedValue({ exists: () => false });
    getDoc.mockResolvedValueOnce({ metadata: { fromCache: true } });
    await expect(settleCash(store, payment, 'Closed')).resolves.toBe(true);
    expect(batch.commit).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem('posCheckout:shops/shop/auto')).superseded).toBe(attempt.id);
    expect(batch.set.mock.calls[3][1]).toMatchObject({ state: 'Closed', pendingCard: null });
  });

  test.each(['online', 'offline', 'cache'])('unpaid can supersede an unresolved card while %s', async mode => {
    const old = await reserve();
    navigator.onLine = mode !== 'offline';
    getDocFromCache.mockResolvedValue({ exists: () => false });
    getDoc.mockResolvedValueOnce({ metadata: { fromCache: mode === 'cache' } });
    await expect(settleCash(store, { ...payment, powerBy: 'Unpaid' }, 'Unpaid')).resolves.toBe(true);
    if (mode === 'online') {
      expect(records.Orders).toMatchObject({ state: 'Unpaid', pendingCard: null });
      expect(records.Table.product).toBe('[]');
      expect(records.success_payment.powerBy).toBe('Unpaid');
      expect(localStorage.getItem('posReader:Orders/opened')).toBeNull();
      await expect(confirm(old)).resolves.toBe('handled');
    } else {
      expect(batch.commit).toHaveBeenCalledTimes(1);
      expect(batch.set.mock.calls[3][1]).toMatchObject({ state: 'Unpaid', pendingCard: null });
      expect(JSON.parse(localStorage.getItem('posCheckout:shops/shop/auto')).superseded).toBe(old.id);
    }
    expect(window.alert).not.toHaveBeenCalled();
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

test.each([true, false])('a full browser exit retains the offline payment ID, navigator.onLine=%s', async online => {
  navigator.onLine = online;
  sessionStorage.removeItem(marker);
  getDocFromCache.mockResolvedValueOnce({ exists: () => false });
  getDoc.mockResolvedValue({ metadata: { fromCache: true } });
  await settleCash(store, payment, 'Closed');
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

describe.each(['Closed', 'Unpaid'])('recover %s', close => {
  test.each(['original', 'changed', 'saved', 'card pending', 'replaced card', 'newer card', 'closed'])('online recovery rechecks %s in a transaction', async mode => {
    navigator.onLine = true;
    const interrupted = JSON.parse(sessionStorage.getItem(marker));
    interrupted.close = close;
    if (close === 'Unpaid') interrupted.payment.powerBy = 'Unpaid';
    interrupted.savedAt -= 86400000;
    if (mode.endsWith('card')) interrupted.superseded = 'pi_first';
    sessionStorage.setItem(marker, JSON.stringify(interrupted));
    const table = { product, posOrder: order };
    getDocFromCache.mockResolvedValueOnce({ data: () => table }).mockResolvedValue({ exists: () => false });
    getDoc.mockResolvedValue({ metadata: { fromCache: false } });
    const tx = {
      set: jest.fn(), update: jest.fn(),
      get: async ref => ({
        exists: () => mode === 'saved',
        data: () => ref.parent.id === 'Table' ? { ...table, product: mode === 'changed' ? '[2]' : product }
          : { state: mode === 'closed' ? 'Closed' : 'Open', pendingCard: mode === 'card pending' || mode.endsWith('card')
            ? { id: mode === 'newer card' ? 'pi_other' : 'pi_first' } : null, tableNum: 'A' }
      })
    };
    runTransaction.mockImplementation((db, callback) => callback(tx));
    await resumeCash(store);
    expect(batch.commit).not.toHaveBeenCalled();
    if (mode === 'original' || mode === 'replaced card') {
      expect(tx.set.mock.calls[0][0].id).toBe('payment-id');
      expect(tx.set).toHaveBeenCalledTimes(3);
      expect(tx.update).toHaveBeenCalledWith(expect.anything(), { state: close, closedAt: payment.dateTime, pendingCard: null });
    } else expect(tx.set).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(marker) === null).toBe(['original', 'saved', 'replaced card'].includes(mode));
  });

  test('offline restart supersedes only the same reader attempt', async () => {
    const saved = JSON.parse(sessionStorage.getItem(marker));
    saved.close = close;
    if (close === 'Unpaid') saved.payment.powerBy = 'Unpaid';
    saved.superseded = 'pi_first';
    sessionStorage.setItem(marker, JSON.stringify(saved));
    localStorage.setItem('posReader:Orders/opened', saved.superseded);
    getDocFromCache.mockResolvedValueOnce({ data: () => ({ product, posOrder: order }) })
      .mockResolvedValue({ exists: () => false });
    await resumeCash(store);
    expect(batch.commit).toHaveBeenCalledTimes(1);
    expect(batch.set.mock.calls[3][1]).toMatchObject({ state: close, pendingCard: null });
  });
});

test('online checkout persists before the first read and marks a transaction as server only', async () => {
  navigator.onLine = true;
  const key = 'posCheckout:shops/shop/auto';
  let answer;
  getDoc.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  let inFlight;
  runTransaction.mockImplementationOnce(async () => {
    inFlight = JSON.parse(localStorage.getItem(key));
    return false;
  });
  const pending = settleCash(store, payment, 'Closed');
  expect(JSON.parse(localStorage.getItem(key))).toMatchObject({ payment, product, close: 'Closed' });
  answer({ metadata: { fromCache: false } });
  await expect(pending).resolves.toBe(false);
  expect(inFlight.requireServer).toBe(true);
  expect(localStorage.getItem(key)).toBeNull();
  expect(batch.commit).not.toHaveBeenCalled();
});

test.each(['transaction', 'reader'])('offline recovery cannot bypass an unresolved %s', async mode => {
  const saved = JSON.parse(sessionStorage.getItem(marker));
  sessionStorage.removeItem(marker);
  if (mode === 'transaction') saved.requireServer = true;
  else localStorage.setItem('posReader:Orders/' + order.id, 'pi_pending');
  localStorage.setItem(marker, JSON.stringify(saved));
  getDocFromCache.mockResolvedValueOnce({ data: () => ({ product, posOrder: order }) })
    .mockResolvedValue({ exists: () => false });
  await resumeCash(store);
  expect(batch.commit).not.toHaveBeenCalled();
  expect(localStorage.getItem(marker)).toBeTruthy();
  expect(window.alert).toHaveBeenCalled();
});
