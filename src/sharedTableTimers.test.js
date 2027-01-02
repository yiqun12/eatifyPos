import { runTransaction, waitForPendingWrites } from 'firebase/firestore';
import { createTableTimers } from './sharedTableTimers';
import { tableRunning } from './tableTimer';

jest.mock('firebase/firestore', () => ({ runTransaction: jest.fn(), waitForPendingWrites: jest.fn() }));
jest.mock('./cartRevision', () => ({
  readCart: key => globalThis.localStorage.getItem(key),
  cacheCart: (key, data) => globalThis.localStorage.setItem(key, data)
}));

const ref = { id: 'shop-A' };
let timers, row, product, written;
const advance = async ms => {
  jest.advanceTimersByTime(ms);
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const online = value => Object.defineProperty(navigator, 'onLine', { configurable: true, value });
beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  online(true);
  timers = createTableTimers({}, jest.fn());
  row = { id: 'desk', count: 'session', isTableItem: true, quantity: 1, itemTotalPrice: 6,
    posTimer: { timerSetAt: Date.now(), absoluteEndTime: Date.now() + 60000, hourlyRate: 6,
      billingRule: 'exact_minute', action: 'Auto Checkout' } };
  product = JSON.stringify([row]);
  written = jest.fn((_, data) => { product = data.product; });
  runTransaction.mockImplementation((_, f) => f({
    get: async () => ({ exists: () => true, data: () => ({ product }) }), update: written
  }));
});
afterEach(() => { timers.dispose(); jest.useRealTimers(); online(true); });

test('two clients expiring the same opening only update a still-running cart', async () => {
  const peer = createTableTimers({}, jest.fn());
  expect(tableRunning('shop', row)).toBe(true);
  timers.update(ref, product);
  peer.update(ref, product);
  await advance(60000);
  expect(written).toHaveBeenCalledTimes(1);
  expect(JSON.parse(product)[0]).toMatchObject({ itemTotalPrice: 0.1, posTimer: null });
  peer.dispose();
});

test.each(['manual', 'moved', 'paid'])('a stale expiry leaves a %s order alone', async change => {
  timers.update(ref, product);
  if (change === 'manual') product = JSON.stringify([{ ...row, posTimer: null, itemTotalPrice: 4.5 }]);
  if (change === 'moved') product = JSON.stringify([{ ...row, count: 'another' }]);
  if (change === 'paid') product = '[]';
  await advance(60000);
  expect(written).not.toHaveBeenCalled();
});

test('recheck the rule and preserve additions made by another browser', async () => {
  timers.update(ref, product);
  row.posTimer.billingRule = 'custom_rule';
  row.posTimer.customInitialSegmentMinutes = 30;
  product = JSON.stringify([row, { id: 'coffee' }]);
  await advance(60000);
  expect(JSON.parse(product)).toEqual([expect.objectContaining({ itemTotalPrice: 3 }), { id: 'coffee' }]);
});

test('offline expiry shows a fee but does not replay an already paid order', async () => {
  online(false);
  localStorage.setItem(ref.id, product);
  timers.update(ref, product);
  await advance(60000);
  expect(JSON.parse(localStorage.getItem(ref.id))[0].itemTotalPrice).toBe(0.1);
  expect(runTransaction).not.toHaveBeenCalled();
  product = '[]';
  online(true);
  window.dispatchEvent(new Event('online'));
  await advance(0);
  expect(runTransaction).toHaveBeenCalledTimes(1);
  expect(written).not.toHaveBeenCalled();
});

test('rescheduling and disposing cancel all pending jobs', async () => {
  for (let i = 0; i < 100; i++) timers.update(ref, product);
  expect(jest.getTimerCount()).toBe(1);
  timers.dispose();
  await advance(61000);
  expect(runTransaction).not.toHaveBeenCalled();
});

test('ordinary rows, open-ended and continue-billing timers need no scheduled write', async () => {
  timers.update(ref, JSON.stringify([{ id: 'food' }, { ...row, posTimer: { timerSetAt: Date.now() } },
    { ...row, posTimer: { ...row.posTimer, action: 'Continue Billing' } }]));
  await advance(61000);
  expect(runTransaction).not.toHaveBeenCalled();
});

test('a reconnect waits for the offline opening to upload before checking its fee', async () => {
  let uploaded;
  waitForPendingWrites.mockImplementationOnce(() => new Promise(resolve => { uploaded = resolve; }));
  online(false);
  localStorage.setItem(ref.id, product);
  timers.update(ref, product);
  await advance(60000);
  online(true);
  window.dispatchEvent(new Event('online'));
  expect(runTransaction).not.toHaveBeenCalled();
  uploaded();
  await advance(0);
  expect(written).toHaveBeenCalledTimes(1);
});

test('a transient sync failure retries only while that table is current', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  runTransaction.mockRejectedValueOnce(new Error('temporary'));
  timers.update(ref, product);
  await advance(60000);
  expect(written).not.toHaveBeenCalled();
  await advance(1000);
  expect(written).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});
