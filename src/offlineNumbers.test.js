/** @jest-environment node */
import { doc, getDocFromServer, onSnapshot, writeBatch } from 'firebase/firestore';
import {
  currentOrder, orderLabel, persistCart, printableOrder, recoverNumber
} from './serviceOrders';
import { watchCounter } from './orderCounter';

jest.mock('firebase/firestore', () => ({
  doc: (parent, collection, id) => ({
    id: id || 'auto1234xyz', parent: { parent }, path: parent.path + '/' + collection + '/' + id
  }),
  getDocFromCache: async () => ({data: () => undefined}),
  getDocFromServer: jest.fn(),
  onSnapshot: jest.fn(),
  writeBatch: jest.fn()
}));

const store = { id: 's', path: 'stripe_customers/u/TitleLogoNameContent/s' };
const before = '2027-01-02-12-59-59-00';
const after = '2027-01-02-13-00-00-00';
const day = '2027-01-01';
const ref = doc(store, 'Orders', 'seen');
const counter = doc(store, 'OrderCounters', day);
function open(table, date = before, shop = store) {
  const tableRef = doc(shop, 'Table', shop.id + '-' + table);
  persistCart(tableRef, { product: '[1]', date, posCartRevision: { writer: 'test' } }, '[]', jest.fn());
  return currentOrder(tableRef.id);
}

beforeEach(() => {
  writeBatch.mockImplementation(() => ({ set: jest.fn(), update: jest.fn(), commit: jest.fn().mockResolvedValue() }));
  jest.clearAllMocks();
  const cache = new Map();
  global.localStorage = {
    getItem: key => cache.get(key) ?? null,
    setItem: (key, value) => cache.set(key, value),
    removeItem: key => cache.delete(key)
  };
  Object.defineProperty(global, 'navigator', { configurable: true, value: { onLine: false } });
});

test('an offline opening continues online numbers and increments the counter in the same batch', async () => {
  recoverNumber({ ref }, { day, number: 5 });
  const first = open('A');
  expect(orderLabel(first)).toBe('#006');
  const batch = writeBatch.mock.results[0].value;
  expect(batch.set).toHaveBeenCalledWith(counter, { last: 6 }, { merge: true });
  expect(batch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ number: 6, state: 'Open' }), { merge: true });
  expect(batch.commit).toHaveBeenCalledTimes(1);
  expect(open('A').number).toBe(6);
  expect((await printableOrder(store, first)).number).toBe(6);
  expect(writeBatch).toHaveBeenCalledTimes(1);
  expect(open('B').number).toBe(7);
  expect(open('X', before, { id: 's2', path: store.path + '2' }).number).toBe(1);
});

test('the day counter primes the till even if a historical report is selected', () => {
  const stop = jest.fn();
  onSnapshot.mockImplementation((ref, receive) => {
    receive({ data: () => ({ last: 8 }) });
    receive({ data: () => ({ last: 5 }) });
    return stop;
  });
  expect(watchCounter(store, day)).toBe(stop);
  expect(open('A').number).toBe(9);
});

test('05:00 rolls over independently of a late acknowledgement for yesterday', async () => {
  const first = open('A');
  expect(open('B', after).number).toBe(1);
  recoverNumber({ ref }, { day: first.day, number: 2 });
  expect(open('late').number).toBe(3);
  expect(open('C', after).number).toBe(2);
  expect(orderLabel(first, '2027-01-02')).toBe('01/01 #001');
});

test('cached receipts restore numeric counters and legacy offline labels stay unchanged', () => {
  for (const localNumber of ['L999', 'L008', 'LOP3OCIAN', 'L12345678']) {
    const ticket = { day, localNumber };
    recoverNumber({ ref }, ticket);
    expect(orderLabel(ticket)).toBe('#' + localNumber);
  }
  expect(open('A').number).toBe(1);
  recoverNumber({ ref }, { day, number: 999 });
  recoverNumber({ ref }, { day, number: 30 });
  expect(orderLabel(open('D'))).toBe('#1000');
});

test('a slow online write cannot let the next offline opening overtake it', async () => {
  writeBatch.mockImplementation(() => ({ set: jest.fn(), commit: () => new Promise(() => {}) }));
  navigator.onLine = true;
  const a = open('A');
  const b = open('B');
  navigator.onLine = false;
  const c = open('C');
  expect([a.number, b.number, c.number]).toEqual([1, 2, 3]);
  expect((await printableOrder(store, a)).number).toBe(1);
  for (const [i, ticket] of [a, b, c].entries()) {
    const batch = writeBatch.mock.results[i].value;
    expect(batch.set).toHaveBeenCalledWith(counter, { last: i + 1 }, { merge: true });
    expect(batch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ posOrder: ticket }));
    expect(batch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      openedAt: before, number: i + 1, state: 'Open'
    }), { merge: true });
  }
  expect(getDocFromServer).not.toHaveBeenCalled();
});

test('an opening after reloading uses the stored maximum, without any network response', () => {
  navigator.onLine = true;
  expect(open('A').number).toBe(1);
  jest.isolateModules(() => {
    const { persistCart, currentOrder } = require('./serviceOrders');
    const ref = doc(store, 'Table', 's-B');
    persistCart(ref, { product: '[1]', date: before, posCartRevision: { writer: 'other' } }, '[]', jest.fn());
    expect(currentOrder('s-B').number).toBe(2);
  });
});

test('a server rejection reconciles only the failed reservation', async () => {
  const { reconcileCounter } = require('./orderCounter');
  const ticket = open('A');
  getDocFromServer.mockResolvedValue({ metadata: { hasPendingWrites: false }, data: () => undefined });
  await reconcileCounter(store, ticket);
  expect(open('B').number).toBe(1);
  const late = reconcileCounter(store, ticket);
  expect(open('C').number).toBe(2);
  await late;
  expect(open('D').number).toBe(3);
});

test('opening with an existing checkout batch records the counter in that batch', () => {
  const batch = { set: jest.fn() };
  persistCart(doc(store, 'Table', 's-A'), { product: '[1]', date: before, posCartRevision: { writer: 'test' } },
    '[]', jest.fn(), { batch, committed: Promise.resolve() });
  expect(batch.set).toHaveBeenCalledWith(counter, { last: 1 }, { merge: true });
  expect(currentOrder('s-A').number).toBe(1);
  expect(writeBatch).not.toHaveBeenCalled();
});

test('storage failure uses a distinct emergency label rather than a duplicate #001', () => {
  localStorage.setItem = () => { throw new Error('quota'); };
  expect(open('F').localNumber).toBe('LAUTO1234');
});
