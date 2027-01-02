import { getDocFromCache, getDocFromServer, writeBatch } from 'firebase/firestore';
import { currentOrder, keepOrder, orderLabel, persistCart, printableOrder } from './serviceOrders';
import { commitOpening, resumeOpenings, stageOpening, trackOpening } from './openingRecovery';

jest.mock('firebase/firestore', () => ({
  doc: (store, collection, id) => ({ collection, id }),
  getDocFromServer: jest.fn(), getDocFromCache: jest.fn(), writeBatch: jest.fn()
}));

const store = { id: 'shop', path: 'stores/shop' };
const key = 'shop-A';
const order = { id: 'party', origin: 'till', day: '2027-01-01', number: 3 };
const payload = { posOrder: order, product: '[{"quantity":1}]' };
let marker, batch;

beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
  jest.spyOn(window, 'alert').mockImplementation(() => {});
  localStorage.setItem('posOrder:' + key, JSON.stringify(order));
  marker = stageOpening(store, key, payload);
  batch = { set: jest.fn(), commit: jest.fn(() => new Promise(() => {})) };
  writeBatch.mockReturnValue(batch);
  getDocFromCache.mockImplementation(async ref => ({ data: () => ({
    OrderCounters: { last: 2 }, Table: { product: '[]', nextOrderId: order.id }, Orders: order
  })[ref.collection] }));
});

afterEach(() => jest.restoreAllMocks());

test('an interrupted opening replays the original number and cart together exactly once', async () => {
  await resumeOpenings(store);
  expect(batch.set.mock.calls.map(([ref]) => ref.collection)).toEqual(['OrderCounters', 'Table', 'Orders']);
  expect(batch.set.mock.calls[0][1]).toEqual({ last: 3 });
  expect(batch.set.mock.calls[1][1]).toEqual(payload);
  expect(batch.set.mock.calls[2][1]).toEqual({ ...order, state: 'Open', tableNum: 'A' });
  await Promise.resolve();
  expect(localStorage.getItem(marker)).toBeNull();
  await resumeOpenings(store);
  expect(batch.commit).toHaveBeenCalledTimes(1);
});

test('the local cache clears the bridge before the network acknowledges', async () => {
  trackOpening(store, order, new Promise(() => {}), marker);
  await Promise.resolve();
  expect(localStorage.getItem(marker)).toBeNull();
});

test('a durable batch or later counter prevents replay', async () => {
  getDocFromCache.mockResolvedValueOnce({ data: () => ({ last: 4 }) });
  await resumeOpenings(store);
  expect(localStorage.getItem(marker)).toBeNull();
  expect(writeBatch).not.toHaveBeenCalled();
});

test.each(['different table contents', 'new party', 'missing prior number'])('no replay on %s', async reason => {
  if (reason === 'new party') localStorage.setItem('posOrder:' + key, JSON.stringify({ ...order, id: 'other' }));
  if (reason === 'missing prior number') getDocFromCache.mockResolvedValueOnce({ data: () => ({ last: 1 }) });
  if (reason === 'different table contents') {
    getDocFromCache.mockResolvedValueOnce({ data: () => ({ last: 2 }) })
      .mockResolvedValueOnce({ data: () => ({ product: '[1]' }) });
  }
  await resumeOpenings(store);
  expect(window.alert).toHaveBeenCalled();
  expect(writeBatch).not.toHaveBeenCalled();
});

test('only a confirmed identical write makes a rejected retry a success', async () => {
  const sent = { ...payload, posCartRevision: { writer: 'this', seq: 2 } };
  const denied = { code: 'permission-denied' };
  batch.commit.mockRejectedValue(denied);
  const remote = data => ({ data: () => data, metadata: { hasPendingWrites: false } });
  getDocFromServer.mockResolvedValueOnce(remote(sent))
    .mockResolvedValueOnce(remote({ ...sent, posCartRevision: { writer: 'other', seq: 2 } }))
    .mockResolvedValueOnce(remote({ ...sent, posOrder: { ...order, number: 4 } }));
  await expect(commitOpening(batch, key, sent)).resolves.toBeUndefined();
  await expect(commitOpening(batch, key, sent)).rejects.toBe(denied);
  await expect(commitOpening(batch, key, sent)).rejects.toBe(denied);
});

test('show, print and reuse the opening number while the online commit is still pending', async () => {
  const table = { id: key, parent: { id: 'Table', parent: store } };
  keepOrder(key, null, { product: '[]', nextOrderId: 'new-party' });
  const data = { product: '[1]', date: '2027-01-02-12-59-59-00', posCartRevision: { writer: 'register', seq: 1 } };
  const edit = jest.fn().mockResolvedValue();
  expect(navigator.onLine).toBe(true);
  persistCart(table, data, '[]', edit);
  const first = currentOrder(key);
  expect(orderLabel(first)).toBe('#001');
  await expect(printableOrder(store, first)).resolves.toEqual(first);
  await persistCart(table, { ...data, product: '[1,2]', posCartRevision: { writer: 'register', seq: 2 } }, '[1]', edit);
  expect(edit).toHaveBeenCalledWith(table, expect.objectContaining({ product: '[1,2]', posOrder: first }));
  expect(batch.commit).toHaveBeenCalledTimes(1);
  expect(getDocFromServer).not.toHaveBeenCalled();
});
