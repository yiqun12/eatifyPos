/** @jest-environment node */
import { doc, updateDoc } from 'firebase/firestore';
import { currentOrder, issueNumber, orderLabel, persistCart, printableOrder, recoverNumber } from './serviceOrders';

jest.mock('firebase/firestore', () => ({
  doc: (parent, collection, id) => ({
    id: id || 'auto1234xyz', parent: { parent }, path: parent.path + '/' + collection + '/' + id
  }),
  updateDoc: jest.fn(),
  runTransaction: () => Promise.reject(new Error('offline')),
  writeBatch: () => ({ set: jest.fn(), commit: () => Promise.resolve() })
}));

const store = { id: 's', path: 'stripe_customers/u/TitleLogoNameContent/s' };
const before = '2027-01-02-12-59-59-00';
const after = '2027-01-02-13-00-00-00';
function open(table, date = before, shop = store) {
  const ref = doc(shop, 'Table', shop.id + '-' + table);
  persistCart(ref, { product: '[1]', date, posCartRevision: { writer: 'test' } }, '[]', jest.fn());
  return currentOrder(ref.id);
}

beforeEach(() => {
  updateDoc.mockResolvedValue(undefined);
  const cache = new Map();
  global.localStorage = {
    getItem: key => cache.get(key) ?? null,
    setItem: (key, value) => cache.set(key, value),
    removeItem: key => cache.delete(key)
  };
  Object.defineProperty(global, 'navigator', { configurable: true, value: { onLine: false } });
});

test('only opening consumes a local number, and another store starts independently', async () => {
  const first = open('A');
  expect(orderLabel(first)).toBe('#L001');
  expect(open('A').localNumber).toBe('L001');
  expect((await printableOrder(store, first)).number).toBe('L001');
  expect(open('B').localNumber).toBe('L002');
  expect(open('X', before, { id: 's2', path: store.path + '2' }).localNumber).toBe('L001');
  expect(open('C').localNumber).toBe('L003');
});

test('05:00 starts a new sequence even if the preceding day times out late', async () => {
  const first = open('A');
  expect(open('B', after).localNumber).toBe('L001');
  const late = { id: 'late', day: first.day };
  expect(await issueNumber(store, late, Promise.resolve())).toBe('L002');
  expect(updateDoc).toHaveBeenCalledWith(expect.anything(), { localNumber: 'L002' });
  expect(open('C', after).localNumber).toBe('L002');
  expect(orderLabel(first, '2027-01-02')).toBe('01/01 #L001');
});

test('cached orders restore the largest short number and legacy labels stay unchanged', () => {
  const ref = doc(store, 'Orders', 'seen');
  for (const localNumber of ['L999', 'L008', 'LOP3OCIAN', 'L12345678']) {
    const ticket = { day: '2027-01-01', localNumber };
    recoverNumber({ ref }, ticket);
    expect(orderLabel(ticket)).toBe('#' + localNumber);
  }
  expect(open('D').localNumber).toBe('L1000');
});

test('a refused opening and recovery without an opening never consume a number', async () => {
  const ticket = { id: 'denied', day: '2027-01-01' };
  expect(await issueNumber(store, ticket, Promise.reject(new Error('denied')))).toBeNull();
  expect(await issueNumber(store, ticket)).toBeNull();
  expect(open('E').localNumber).toBe('L001');
});

test('when the counter cannot be saved the original fallback avoids reusing L001', () => {
  localStorage.setItem = () => { throw new Error('quota'); };
  expect(open('F').localNumber).toBe('LAUTO1234');
});
