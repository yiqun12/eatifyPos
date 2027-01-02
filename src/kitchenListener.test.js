import { listenKitchen } from './kitchenListener';
import { onSnapshot } from 'firebase/firestore';

jest.mock('firebase/firestore', () => ({
  collection: (...parts) => parts.join('/'), onSnapshot: jest.fn(),
  orderBy: (...args) => args, startAfter: value => ({ after: value }),
  where: (...args) => args, query: (...args) => args, limit: n => n, Timestamp: class {}
}));

const job = (id, queuedAt = 7) => ({
  id, data: () => ({ queuedAt }), metadata: { hasPendingWrites: queuedAt === null }
});
const tail = (head, fromCache = false) => ({
  docs: [head], metadata: { fromCache, hasPendingWrites: head.metadata.hasPendingWrites }
});
const added = doc => ({ docChanges: () => [{ type: 'added', doc }] });
let subscriptions;
const handle = jest.fn();
const start = () => listenKitchen('db', 'uid', 'store', 'SendToKitchen', handle);

beforeEach(() => {
  sessionStorage.clear();
  subscriptions = [];
  onSnapshot.mockImplementation((source, ...args) => {
    const stop = jest.fn();
    subscriptions.push({ source, receive: args[args.length - 2], stop });
    return stop;
  });
});

test('the server cursor skips historical tickets and catches live jobs independent of device clocks', () => {
  const dispose = start();
  const [bootstrap, legacy] = subscriptions;
  bootstrap.receive(tail(job('past', 10), true));
  expect(subscriptions).toHaveLength(2);
  bootstrap.receive(tail(job('past', 20)));
  const live = subscriptions[2];
  expect(live.source).toContainEqual({ after: 20 });
  expect(handle).not.toHaveBeenCalled();
  legacy.receive(added(job('live', null)));
  expect(handle).not.toHaveBeenCalled();
  live.receive(added(job('live', null)));
  live.receive(added(job('live', 21)));
  expect(handle).toHaveBeenCalledTimes(1);
  legacy.receive(added({ id: 'legacy', data: () => ({ date: 'legacy' }) }));
  expect(handle).toHaveBeenCalledTimes(2);
  dispose();
  expect(subscriptions.every(s => s.stop.mock.calls.length > 0)).toBe(true);
});

test('pending local jobs print offline and do not print again after a tab reload', () => {
  const dispose = start();
  subscriptions[0].receive(tail(job('local', null), true));
  expect(handle).toHaveBeenCalledTimes(1);
  dispose();
  start();
  subscriptions[2].receive(tail(job('local', null), true));
  expect(handle).toHaveBeenCalledTimes(1);
});
