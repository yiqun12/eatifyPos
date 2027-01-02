import { getDocFromCache, getDocFromServer, runTransaction, writeBatch } from 'firebase/firestore';
import { pendingCartWrite } from './cartRevision';
import { moveOrder } from './moveOrder';

jest.mock('firebase/firestore', () => ({
  serverTimestamp: () => 'pending',
  doc: (...args) => args.join('/'), collection: (...args) => args.join('/'),
  getDocFromCache: jest.fn(), getDocFromServer: jest.fn(), runTransaction: jest.fn(), writeBatch: jest.fn()
}));
jest.mock('./cartRevision', () => ({
  pendingCartWrite: jest.fn(),
  readCart: key => global.localStorage.getItem(key),
  cacheCart: (key, rows) => global.localStorage.setItem(key, rows)
}));

const tea = { id: 'tea', count: 'one', quantity: 1, itemTotalPrice: 3, attributeSelected: {} };
const first = JSON.stringify([tea]);
const fields = {};
const snapshot = path => {
  const key = path.split('/').pop();
  return {
    exists: () => fields[key] != null,
    metadata: { fromCache: !navigator.onLine },
    data: () => fields[key] == null ? undefined : { product: fields[key] }
  };
};
const set = jest.fn();
const clean = items => items;
const move = (target = 'B') =>
  moveOrder('db', 'test', 'shop', 'A', target, clean);

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  Object.assign(fields, { 'shop-A': first, 'shop-B': '[]', 'shop-A-isSent': first, 'shop-B-isSent': null });
  for (const [key, value] of Object.entries(fields)) if (value) localStorage.setItem(key, value);
  runTransaction.mockImplementation((db, action) => action({ get: snapshot, set }));
});
afterEach(() => jest.restoreAllMocks());

test('rejects a self move before accessing the database', async () => {
  await expect(move('A')).rejects.toThrow();
  expect(runTransaction).not.toHaveBeenCalled();
  expect(localStorage.getItem('shop-A')).toBe(first);
});

test('a pending local addition moves immediately without waiting for upload', async () => {
  pendingCartWrite.mockReturnValueOnce(new Promise(() => {}));
  fields['shop-A'] = JSON.stringify([{ ...tea, quantity: 2, itemTotalPrice: 6 }]);
  getDocFromCache.mockImplementation(snapshot);
  const commit = jest.fn(() => new Promise(() => {}));
  writeBatch.mockReturnValue({ set, commit });
  await move();
  expect(runTransaction).not.toHaveBeenCalled();
  expect(getDocFromServer).not.toHaveBeenCalled();
  expect(commit).toHaveBeenCalledTimes(1);
  expect(set.mock.calls[0][1].data).toEqual([tea]);
  expect(localStorage.getItem('shop-B')).toBe(fields['shop-A']);
});

test('an occupied destination and a new item on the source are included even with stale local rows', async () => {
  const extra = { ...tea, id: 'coffee', count: 'two' };
  fields['shop-A'] = JSON.stringify([tea, extra]);
  fields['shop-B'] = JSON.stringify([{ ...tea, count: 'three' }]);
  const result = await move();
  expect(result.targetWasEmpty).toBe(false);
  expect(set.mock.calls[0][1].data).toEqual([extra]);
  expect(JSON.parse(localStorage.getItem('shop-B'))).toEqual(expect.arrayContaining([
    extra, expect.objectContaining({ id: 'tea', quantity: 2 })
  ]));
  expect(localStorage.getItem('shop-A')).toBe('[]');
});

test('a repeat click on a now empty source has no order or ticket to write', async () => {
  fields['shop-A'] = '[]';
  expect(await move()).toBeNull();
  expect(set).not.toHaveBeenCalled();
});

test('new desk without kitchen history moves both baselines before listeners catch up', async () => {
  await move();
  expect(set.mock.calls.map(([ref, data]) => [ref.split('/').pop(), data.product])).toEqual([
    ['shop-A', '[]'], ['shop-B', first], ['shop-A-isSent', '[]'], ['shop-B-isSent', first]
  ]);
  expect(localStorage.getItem('shop-A-isSent')).toBe('[]');
  expect(localStorage.getItem('shop-B-isSent')).toBe(first);
  expect(localStorage.getItem('shop-B')).toBe(first);
});

test('the printed portion follows the retained row when merging the same dish', async () => {
  fields['shop-B'] = JSON.stringify([{ ...tea, count: 'two' }]);
  localStorage.setItem('shop-B', fields['shop-B']);
  await move();
  expect(JSON.parse(localStorage.getItem('shop-B'))[0]).toMatchObject({ quantity: 2, count: 'two' });
  expect(JSON.parse(localStorage.getItem('shop-B-isSent'))[0]).toMatchObject({ quantity: 1, count: 'two' });
});

test('malformed kitchen history still prevents overwriting a desk', async () => {
  fields['shop-B-isSent'] = 'null';
  await expect(move()).rejects.toThrow();
  expect(set).not.toHaveBeenCalled();
  expect(localStorage.getItem('shop-A')).toBe(first);
});

test('a rejected commit cannot clear local orders or kitchen records', async () => {
  runTransaction.mockImplementationOnce(async (db, action) => {
    await action({ get: snapshot, set });
    throw new Error('rejected');
  });
  await expect(move()).rejects.toThrow('rejected');
  expect(localStorage.getItem('shop-A')).toBe(first);
  expect(localStorage.getItem('shop-A-isSent')).toBe(first);
});

test('offline moves can use an empty destination without a kitchen record', async () => {
  jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  getDocFromCache.mockImplementation(snapshot);
  fields['shop-A-isSent'] = '[]';
  const commit = jest.fn().mockResolvedValue(undefined);
  writeBatch.mockReturnValue({ set, commit });
  await move();
  expect(commit).toHaveBeenCalledTimes(1);
  expect(set).toHaveBeenCalledTimes(5);
  expect(set.mock.calls[0][1]).toMatchObject({ selectedTable: 'A', data: [tea] });
  expect(localStorage.getItem('shop-B-isSent')).toBe(first);
});

test.each([true, false])('offline picker preserves a destination with missing cache, history backup %s', async backup => {
  jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const coffee = { ...tea, id: 'coffee', count: 'other' };
  const pickerCart = JSON.stringify([coffee]);
  if (backup) localStorage.setItem('shop-B-isSent', pickerCart);
  getDocFromCache.mockImplementation(async path => {
    if (path.endsWith('shop-B')) throw new Error('unavailable');
    return snapshot(path);
  });
  writeBatch.mockReturnValue({ set, commit: () => Promise.resolve() });
  const result = await moveOrder('db', 'test', 'shop', 'A', 'B', clean, pickerCart);
  expect(result.targetWasEmpty).toBe(false);
  expect(getDocFromServer).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem('shop-B'))).toEqual([tea, coffee]);
  expect(JSON.parse(localStorage.getItem('shop-B-isSent'))).toEqual(backup ? [tea, coffee] : [tea]);
});
