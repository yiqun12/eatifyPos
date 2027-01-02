import { getDocFromServer, runTransaction } from 'firebase/firestore';
import { commitOpening } from './openingRecovery';
import { openingTable, pendingOpening } from './openingConfirmation';
import { currentOrder, keepOrder, orderLabel, printableOrder } from './serviceOrders';

jest.mock('firebase/firestore', () => ({
  doc: (store, collection, id) => ({ collection, id }),
  getDocFromServer: jest.fn(), runTransaction: jest.fn()
}));

const store = { path: 'shops/shop', id: 'shop' };
const table = { id: 'shop-A', parent: { parent: store } };
const order = { id: 'party', number: 3, origin: 'mine', day: '2027-01-01' };
const payload = { product: '[1]', posOrder: order, posCartRevision: { writer: 'mine', seq: 1 } };
const denied = { code: 'permission-denied' };
const empty = { product: '[]', nextOrderId: order.id };
let tx;
beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  keepOrder(table.id, order);
  localStorage.setItem('posCartPending:' + table.id, 'mine:1');
  getDocFromServer.mockResolvedValue({ data: () => empty, metadata: {} });
  tx = { set: jest.fn(), get: async ref => ({
    data: () => ref === table ? empty : { last: 4 }, exists: () => false
  }) };
  runTransaction.mockImplementation((db, fn) => fn(tx));
});

test('the UI and printer wait for the confirmed number on a counter collision', async () => {
  const pending = commitOpening({ commit: async () => { throw denied; } }, table, payload);
  expect(orderLabel(order)).toBe('');
  expect(openingTable(table.id)).toBe(true);
  const print = printableOrder(store, order);
  await pending;
  expect(tx.set.mock.calls.map(([, value]) => value)).toEqual([
    { last: 5 }, { ...payload, posOrder: { ...order, number: 5 } },
    { ...order, number: 5, tableNum: 'A', state: 'Open' }
  ]);
  expect(orderLabel(currentOrder(table.id))).toBe('#005');
  expect((await print).number).toBe(5);
  expect(openingTable(table.id)).toBe(false);
});

test.each(['occupied', 'other party', 'changed locally', 'already saved', 'behind'])('stop if %s', async reason => {
  if (reason === 'changed locally') localStorage.setItem('posCartPending:' + table.id, 'mine:2');
  const seat = { ...empty };
  if (reason === 'other party') seat.nextOrderId = 'second';
  if (reason === 'occupied') seat.product = '[2]';
  tx.get = async ref => ({
    data: () => ref === table ? seat : { last: reason === 'behind' ? 1 : 3 },
    exists: () => reason === 'already saved'
  });
  const pending = commitOpening({ commit: async () => { throw denied; } }, table, payload);
  const print = printableOrder(store, order);
  await expect(pending).rejects.toBe(denied);
  expect(await print).toBeNull();
  expect(tx.set).not.toHaveBeenCalled();
  expect(pendingOpening(order.id)).toBeUndefined();
});

test('losing connectivity releases the local reservation and forbids renumbering it later', async () => {
  let reject;
  const pending = commitOpening({ commit: () => new Promise((_, fail) => { reject = fail; }) }, table, payload);
  const print = printableOrder(store, order);
  window.dispatchEvent(new Event('offline'));
  expect(await print).toEqual(order);
  reject(denied);
  await expect(pending).rejects.toBe(denied);
  expect(runTransaction).not.toHaveBeenCalled();
});
