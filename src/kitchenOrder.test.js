import { writeBatch } from 'firebase/firestore';
import { kitchenChanges, sendKitchenOrder, trackKitchenWrite } from './kitchenOrder';

jest.mock('firebase/firestore', () => ({
  doc: (...args) => args.join('/'), collection: (...args) => args.join('/'), writeBatch: jest.fn()
}));

const item = { id: 'tea', count: '1', quantity: 2, itemTotalPrice: 6 };
const key = 'shop-A-isSent';
const original = JSON.stringify([item]);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(key, original);
});
afterEach(() => jest.restoreAllMocks());

test.each([[3, 'SendToKitchen'], [1, 'DeletedSendToKitchen']])(
  'two returns before acknowledgement only enqueue one %s-quantity change', (quantity, job) => {
    const batch = { set: jest.fn(), commit: jest.fn(() => new Promise(() => {})) };
    writeBatch.mockReturnValue(batch);
    const cart = [{ ...item, quantity, itemTotalPrice: quantity * 3 }];
    const send = () => sendKitchenOrder('db', 'user', 'shop', 'A', cart, rows => rows);
    send();
    send();
    expect(batch.commit).toHaveBeenCalledTimes(1);
    expect(batch.set).toHaveBeenCalledTimes(2);
    expect(batch.set.mock.calls[0][0]).toContain(job);
    expect(batch.set.mock.calls[0][1].data).toEqual([{ ...item, quantity: 1, itemTotalPrice: 3 }]);
    expect(batch.set.mock.calls[1][1].product).toBe(JSON.stringify(cart));
  }
);

test('a failed batch restores its baseline unless a newer send has replaced it', async () => {
  jest.spyOn(window, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  trackKitchenWrite(key, '[]', Promise.reject(new Error('rejected')));
  await Promise.resolve();
  expect(localStorage.getItem(key)).toBe(original);
  trackKitchenWrite(key, '[]', Promise.reject(new Error('rejected')));
  localStorage.setItem(key, '[{"quantity":4}]');
  await Promise.resolve();
  expect(localStorage.getItem(key)).toBe('[{"quantity":4}]');
});

const tea = (count, quantity = 1, attributeSelected = {}) =>
  ({ ...item, count, quantity, attributeSelected, itemTotalPrice: quantity * 3 });

test('removing and restoring a dish between sends refreshes the baseline without tickets', () => {
  const batch = { set: jest.fn(), commit: jest.fn(() => new Promise(() => {})) };
  writeBatch.mockReturnValue(batch);
  const send = rows => sendKitchenOrder('db', 'user', 'shop', 'A', rows, data => data);
  send([tea('new', 2)]);
  expect(batch.set).toHaveBeenCalledTimes(1);
  expect(JSON.parse(localStorage.getItem(key))).toEqual([tea('new', 2)]);
  send([]);
  send([tea('again', 2)]);
  expect(batch.set.mock.calls.filter(([, value]) => value.data).map(([name, value]) =>
    [name.split('/').pop(), value.data[0].quantity])).toEqual([
    ['DeletedSendToKitchen', 2], ['SendToKitchen', 2]
  ]);
});

test.each([[3, 2, 'DeletedSendToKitchen'], [2, 3, 'SendToKitchen']])(
  'a rebuilt dish with quantity %i to %i prints only the difference', (oldQty, newQty, job) => {
    const changes = kitchenChanges([tea('a', oldQty)], [tea('b', newQty)]);
    expect(changes).toEqual([[job, [tea(job === 'SendToKitchen' ? 'b' : 'a')]]]);
  }
);

test('matching choices aggregate across rows without mutating selections or mixing products', () => {
  const attrs = { Extras: Object.freeze(['Mint', 'Ice']), Size: 'L' };
  const other = { Size: 'L', Extras: ['Ice', 'Mint'] };
  const sent = [tea('a', 1, attrs), tea('b', 1, other)];
  expect(kitchenChanges(sent, [tea('c', 2, other)])).toEqual([]);
  const newItem = { ...tea('c', 1, other), id: 'coffee' };
  expect(kitchenChanges(sent, [tea('b', 1, other), newItem])).toEqual([
    ['SendToKitchen', [newItem]], ['DeletedSendToKitchen', [sent[0]]]
  ]);
});

test.each([
  [{ Temp: 'Hot' }, { Temp: 'Cold' }],
  [{}, { 'Customized Option': ['No sugar'] }],
  [{ Extras: ['Ice'] }, { Extras: ['Ice', 'Mint'] }]
])('same row, different kitchen instructions replace the old ticket', (from, to) => {
  const before = tea('a', 1, from);
  const after = tea('a', 1, to);
  expect(kitchenChanges([before], [after])).toEqual([
    ['SendToKitchen', [after]], ['DeletedSendToKitchen', [before]]
  ]);
});

test('price-only edits do not reprint or hide a real kitchen note', () => {
  const price = { ...tea('a', 1, { 'Customized Option': ['改价'] }), itemTotalPrice: 5 };
  expect(kitchenChanges([tea('a')], [price])).toEqual([]);
  expect(kitchenChanges([price], [tea('a', 1, { 'Customized Option': ['改价', 'No ice'] })])).toHaveLength(2);
});

test('timed sessions keep their own IDs regardless of price, remarks and localized start times', () => {
  const first = { ...tea('a'), isTableItem: true, attributeSelected: { 开台商品: ['Start Time: 15:30'] } };
  const updated = { ...first, tableRemarks: 'table A', attributeSelected: { 开台商品: ['开台时间-12345'] } };
  const second = { ...updated, count: 'b' };
  expect(kitchenChanges([first], [updated, second])).toEqual([['SendToKitchen', [second]]]);
  expect(kitchenChanges([first, second], [second])).toEqual([['DeletedSendToKitchen', [first]]]);
});
