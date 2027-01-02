import { runTransaction } from 'firebase/firestore';
import { saveSeatLayout, SeatLayoutError } from './seatLayout';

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
