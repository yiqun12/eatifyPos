import { writeBatch } from 'firebase/firestore';
import { kitchenChanges, sendKitchenOrder, trackKitchenWrite } from './kitchenOrder';

jest.mock('firebase/firestore', () => ({
  serverTimestamp: () => 'pending',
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
    [name.split('/').slice(-2)[0], value.data[0].quantity])).toEqual([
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

test.each([
  { isTableItem: true }, { posTimer: { timerSetAt: 1 } },
  { attributeSelected: { 开台商品: ['Start Time: 15:30'] } }
])('timed items print once per session and cancel only when removed (%j)', fields => {
  const first = { ...tea('a'), ...fields };
  const updated = { ...first, itemTotalPrice: 12, tableRemarks: 'ended',
    attributeSelected: { 开台商品: ['开台时间-12345'] } };
  const second = { ...first, count: 'b' };
  expect(kitchenChanges([], [first])).toEqual([['SendToKitchen', [first]]]);
  expect(kitchenChanges([first], [updated])).toEqual([]);
  expect(kitchenChanges([first], [updated, second])).toEqual([['SendToKitchen', [second]]]);
  expect(kitchenChanges([first, second], [second])).toEqual([['DeletedSendToKitchen', [first]]]);
});

const surcharge = (amount, count) => ({
  id: 'SURCHARGE_ITEM', count, quantity: 1, subtotal: amount, itemTotalPrice: amount
});

test('adding or removing a surcharge prints just that change alongside already sent dishes', () => {
  const fee = surcharge(4, 'first');
  const order = [tea('a')];
  expect(kitchenChanges(order, [...order, fee])).toEqual([['SendToKitchen', [fee]]]);
  expect(kitchenChanges([...order, fee], order)).toEqual([['DeletedSendToKitchen', [fee]]]);
  expect(kitchenChanges([fee], [surcharge(4, 'rebuilt')])).toEqual([]);
});

test('changing a sent surcharge replaces the previous amount even with quantity one', () => {
  const first = surcharge(4, 'first');
  const next = surcharge(6.5, 'second');
  expect(kitchenChanges([first], [next])).toEqual([
    ['SendToKitchen', [next]], ['DeletedSendToKitchen', [first]]
  ]);
});

test('two registers share a ticket for the same edit, but a later reorder gets a fresh ticket', () => {
  const send = (old, next, revision) => {
    const batch = { set: jest.fn(), commit: jest.fn(() => Promise.resolve()) };
    writeBatch.mockReturnValue(batch);
    sendKitchenOrder('db', 'uid', 'shop', 'A', next, rows => rows, JSON.stringify(old), revision);
    expect(batch.set).toHaveBeenCalledTimes(2);
    expect(batch.set.mock.calls[0][1].queuedAt).toBe('pending');
    return [batch.set.mock.calls[0][0], batch.set.mock.calls[1][1].kitchenRevision];
  };
  const first = send([], [tea('left')], 'opened');
  expect(send([], [tea('right')], 'opened')).toEqual(first);
  const cancel = send([tea('left')], [], first[1]);
  expect(send([], [tea('again')], cancel[1])[0]).not.toBe(first[0]);
  expect(send([], [tea('another-table-session')], 'reopened')[0]).not.toBe(first[0]);
});
