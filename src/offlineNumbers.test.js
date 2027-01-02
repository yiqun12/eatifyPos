/** @jest-environment node */
import { doc, onSnapshot, runTransaction, writeBatch } from 'firebase/firestore';
import {
  currentOrder, issueNumber, orderLabel, persistCart, printableOrder, recoverNumber
} from './serviceOrders';
import { watchCounter } from './orderCounter';

jest.mock('firebase/firestore', () => ({
  doc: (parent, collection, id) => ({
    id: id || 'auto1234xyz', parent: { parent }, path: parent.path + '/' + collection + '/' + id
  }),
  increment: by => ({ by }),
  onSnapshot: jest.fn(),
  runTransaction: jest.fn(),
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
  runTransaction.mockRejectedValue(new Error('offline'));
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
  expect(batch.set).toHaveBeenCalledWith(counter, { last: { by: 1 } }, { merge: true });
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
  const late = { id: 'late', day: first.day };
  expect(await issueNumber(store, late, Promise.resolve())).toBe(2);
  expect(writeBatch.mock.results[2].value.update).toHaveBeenCalledWith(doc(store, 'Orders', 'late'), { number: 2 });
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

test('rejected openings and failed recovery do not advance the counter', async () => {
  const ticket = { id: 'denied', day };
  jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(await issueNumber(store, ticket, Promise.reject(new Error('denied')))).toBeNull();
    expect(await issueNumber(store, ticket)).toBeNull();
    expect(writeBatch).not.toHaveBeenCalled();
    expect(open('E').number).toBe(1);
  } finally { console.error.mockRestore(); }
});

test('a sudden disconnect reserves earlier queued openings before the next offline table', async () => {
  recoverNumber({ ref }, { day, number: 2 });
  let ack;
  const opened = new Promise(resolve => { ack = resolve; });
  const a = issueNumber(store, { id: 'a', day }, opened);
  const b = issueNumber(store, { id: 'b', day }, opened);
  expect(open('C').number).toBe(5);
  ack();
  expect(await Promise.all([a, b])).toEqual([3, 4]);
  expect(runTransaction).not.toHaveBeenCalled();
});

test('a lost reply to a submitted transaction never schedules a second increment', async () => {
  const tx = { get: async r => ({ exists: () => true, data: () => r.id === day ? { last: 7 } : {} }), set: jest.fn() };
  runTransaction.mockImplementation(async (_, allocate) => {
    await allocate(tx);
    throw new Error('connection lost');
  });
  expect(await issueNumber(store, { id: 'uncertain', day }, Promise.resolve())).toBe(8);
  expect(writeBatch.mock.results[0].value.set).toHaveBeenCalledWith(counter, { last: 8 }, { merge: true });
  expect(open('D').number).toBe(9);
});

test('storage failure uses a distinct emergency label rather than a duplicate #001', () => {
  localStorage.setItem = () => { throw new Error('quota'); };
  expect(open('F').localNumber).toBe('LAUTO1234');
});
