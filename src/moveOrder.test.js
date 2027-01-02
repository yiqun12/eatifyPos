import { getDocFromCache, runTransaction, writeBatch } from 'firebase/firestore';
import { pendingCartWrite } from './cartRevision';
import { moveOrder } from './moveOrder';

jest.mock('firebase/firestore', () => ({
  serverTimestamp: () => 'pending',
  doc: (...args) => args.join('/'), collection: (...args) => args.join('/'),
  getDocFromCache: jest.fn(), runTransaction: jest.fn(), writeBatch: jest.fn()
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
    data: () => ({ product: fields[key] })
  };
};
const set = jest.fn();
const clean = items => items;
const move = (target = 'B', empty = true) =>
  moveOrder('db', 'test', 'shop', 'A', target, empty, first, clean);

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

test('an online move waits for a recent cart edit before reading the desks', async () => {
  let release;
  pendingCartWrite.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const result = move();
  expect(runTransaction).not.toHaveBeenCalled();
  release();
  await result;
  expect(runTransaction).toHaveBeenCalledTimes(1);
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
  await move('B', false);
  expect(JSON.parse(localStorage.getItem('shop-B'))[0]).toMatchObject({ quantity: 2, count: 'two' });
  expect(JSON.parse(localStorage.getItem('shop-B-isSent'))[0]).toMatchObject({ quantity: 1, count: 'two' });
});

test.each([['shop-B', first], ['shop-A', '[]'], ['shop-B-isSent', 'null']])(
  'invalid or changed %s aborts the entire move', async (key, data) => {
    fields[key] = data;
    await expect(move()).rejects.toThrow();
    expect(set).not.toHaveBeenCalled();
    expect(localStorage.getItem('shop-A')).toBe(first);
  }
);

test('a rejected commit cannot clear local orders or kitchen records', async () => {
  runTransaction.mockImplementationOnce(async (db, action) => {
    await action({ get: snapshot, set });
    throw new Error('rejected');
  });
  await expect(move()).rejects.toThrow('rejected');
  expect(localStorage.getItem('shop-A')).toBe(first);
  expect(localStorage.getItem('shop-A-isSent')).toBe(first);
});

test('offline requires complete cached records and queues one batch including new jobs', async () => {
  jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  getDocFromCache.mockImplementation(snapshot);
  await expect(move()).rejects.toThrow('Incomplete');
  expect(writeBatch).not.toHaveBeenCalled();
  fields['shop-B-isSent'] = '[]';
  fields['shop-A-isSent'] = '[]';
  const commit = jest.fn().mockResolvedValue(undefined);
  writeBatch.mockReturnValue({ set, commit });
  await move();
  expect(commit).toHaveBeenCalledTimes(1);
  expect(set).toHaveBeenCalledTimes(5);
  expect(set.mock.calls[0][1]).toMatchObject({ selectedTable: 'A', data: [tea] });
});
