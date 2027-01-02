import { runTransaction } from 'firebase/firestore';
import { createSeatLayoutSync, saveSeatLayout, SeatLayoutError } from './seatLayout';

jest.mock('firebase/firestore', () => ({
  doc: (...path) => path.length === 1 ? { id: 'new-order-' + path[0].id } : path[path.length - 1],
  runTransaction: jest.fn()
}));
jest.mock('./cartRevision', () => ({ readCart: key => globalThis.localStorage.getItem(key) }));

const layout = (...names) => JSON.stringify({ table: names.map(tableName => ({ tableName })) });
const original = layout('A', 'B');
const save = next => saveSeatLayout({}, 'user', 'shop', original, next);
let data, tx;
beforeEach(() => {
  localStorage.clear();
  data = { shop: { restaurant_seat_arrangement: original }, 'shop-A': { product: '[]' } };
  tx = {
    get: jest.fn(async id => ({
      ref: { id, parent: { id: 'Table' } }, exists: () => id in data, data: () => data[id]
    })),
    set: jest.fn(), delete: jest.fn(), update: jest.fn()
  };
  runTransaction.mockImplementation((db, action) => action(tx));
});

test('changes empty tables and layout in a single transaction', async () => {
  const next = layout('B', 'C');
  await save(next);
  expect(tx.delete).toHaveBeenCalledWith(expect.objectContaining({ id: 'shop-A' }));
  expect(tx.set).toHaveBeenCalledWith(expect.objectContaining({ id: 'shop-C' }), {
    product: '[]', nextOrderId: 'new-order-Table'
  });
  expect(tx.update).toHaveBeenCalledWith('shop', { restaurant_seat_arrangement: next });
});

test('moving or recreating a table with the same name preserves its cart', async () => {
  data['shop-A'].product = '[{"quantity":1}]';
  await save(layout('B', 'A'));
  expect(tx.get).toHaveBeenCalledTimes(1);
  expect(tx.delete).not.toHaveBeenCalled();
  expect(tx.set).not.toHaveBeenCalled();
});

test.each(['local', 'remote', 'invalid', 'changed layout', 'existing cart'])(
  'rejects an unsafe change (%s)', async scenario => {
    if (scenario === 'local') localStorage.setItem('shop-A', '[{}]');
    if (scenario === 'remote') data['shop-A'].product = '[{}]';
    if (scenario === 'invalid') data['shop-A'].product = '?';
    if (scenario === 'changed layout') data.shop.restaurant_seat_arrangement = layout('D');
    if (scenario === 'existing cart') data['shop-C'] = { product: '[{}]' };
    const next = scenario === 'existing cart' ? layout('A', 'B', 'C') : layout('B');
    await expect(save(next)).rejects.toThrow(SeatLayoutError);
    expect(tx.delete).not.toHaveBeenCalled();
    expect(tx.set).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
  }
);

test('adding a seat for an existing empty table preserves its next order ID', async () => {
  data['shop-C'] = { product: '[]', nextOrderId: 'reserved' };
  await save(layout('A', 'B', 'C'));
  expect(tx.set).not.toHaveBeenCalled();
  expect(tx.delete).not.toHaveBeenCalled();
  expect(tx.update).toHaveBeenCalledTimes(1);
});

describe('seat layout refresh and save ordering', () => {
  const key = 'shop_restaurant_seat_arrangement';
  const next = layout('B', 'C');
  const snapshot = (value, fromCache = false) => ({
    exists: () => true, metadata: { fromCache }, data: () => ({ restaurant_seat_arrangement: value })
  });

  test('discard read finishing after save cannot undo the confirmed layout', async () => {
    const sync = createSeatLayoutSync('shop');
    let resolve;
    const reading = sync.refresh(() => new Promise(done => { resolve = done; }));
    await sync.save(next, async () => {});
    resolve(snapshot(original));
    expect(await reading).toBeUndefined();
    await sync.refresh(() => snapshot(original, true));
    expect(localStorage.getItem(key)).toBe(next);
    await sync.refresh(() => snapshot(original));
    expect(localStorage.getItem(key)).toBe(original);
  });

  test('a second save or refresh cannot race a pending commit, and failure allows retry', async () => {
    const sync = createSeatLayoutSync('shop');
    let reject;
    const saving = sync.save(next, () => new Promise((_, fail) => { reject = fail; }));
    await expect(sync.save(original, jest.fn())).rejects.toThrow(SeatLayoutError);
    const read = jest.fn();
    await sync.refresh(read);
    expect(read).not.toHaveBeenCalled();
    reject(new Error('offline'));
    await expect(saving).rejects.toThrow('offline');
    expect(localStorage.getItem(key)).toBeNull();
    await sync.save(next, async () => {});
    expect(localStorage.getItem(key)).toBe(next);
  });

  test('quota failure serves confirmed data until storage recovers', async () => {
    const sync = createSeatLayoutSync('shop');
    localStorage.setItem(key, original);
    const set = jest.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota');
    });
    try {
      expect(await sync.save(next, async () => {})).toBe(false);
      expect(localStorage.getItem(key)).toBe(original);
      expect(sync.message()).toEqual({type:'seatLayoutFallback', store:key, layout:next});
      await sync.refresh(() => snapshot(next));
      expect(sync.message()).toBe(key);
      expect(localStorage.getItem(key)).toBe(next);
    } finally {
      set.mockRestore();
    }
  });
});
