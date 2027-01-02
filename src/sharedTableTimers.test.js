import { runTransaction, waitForPendingWrites } from 'firebase/firestore';
import { createTableTimers } from './sharedTableTimers';
import { cartWithTimerRules, tableRunning } from './tableTimer';

jest.mock('firebase/firestore', () => ({ runTransaction: jest.fn(), waitForPendingWrites: jest.fn() }));
jest.mock('./cartRevision', () => ({
  readCart: key => globalThis.localStorage.getItem(key),
  cacheCart: (key, data) => globalThis.localStorage.setItem(key, data)
}));

const ref = { id: 'shop-A', path: 'account/shop/Table/shop-A' };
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

const rule = { billingRule: 'custom_rule', customFirstBlockDuration: 60,
  customInitialSegmentMinutes: 15, customSubsequentSegmentMinutes: 15 };
const local = () => JSON.parse(localStorage.getItem(ref.id))[0];

const patch = () => ({ session: { ...rule, timerSetAt: row.posTimer.timerSetAt } });

test.each(['settled', 'paid', 'moved', 'reused'])(
  'a delayed Firestore rule patch cannot change a %s opening', scenario => {
    const timerRules = patch();
    if (scenario === 'settled') product = JSON.stringify([{ ...row, posTimer: null, itemTotalPrice: 4.5 }]);
    if (scenario === 'paid') product = '[]';
    if (scenario === 'moved') product = JSON.stringify([{ ...row, count: 'other' }]);
    if (scenario === 'reused') product = JSON.stringify([{ ...row,
      posTimer: { ...row.posTimer, timerSetAt: row.posTimer.timerSetAt + 100 } }]);
    expect(cartWithTimerRules({ product, timerRules })).toBe(product);
  });

test('rule patches preserve other items, rate and deadline across edits and reload', () => {
  const timerRules = patch();
  const other = { ...row, count: 'second' };
  const cart = { product: JSON.stringify([row, other, { id: 'coffee' }]), timerRules };
  Object.assign(timerRules.session, { hourlyRate: 123, absoluteEndTime: 0 });
  expect(JSON.parse(cartWithTimerRules(cart))).toEqual([
    { ...row, posTimer: { ...row.posTimer, ...rule } }, other, { id: 'coffee' }
  ]);
  timerRules.session.customInitialSegmentMinutes = 30;
  const saved = cartWithTimerRules(cart);
  expect(JSON.parse(saved)[0].posTimer.customInitialSegmentMinutes).toBe(30);
  expect(cartWithTimerRules({ product: saved })).toBe(saved);
});

test('offline expiry uses the cached rule and rechecks the server rule on reconnect', async () => {
  online(false);
  const timerRules = patch();
  const cached = cartWithTimerRules({ product, timerRules });
  localStorage.setItem(ref.id, cached);
  timers.update(ref, cached);
  await advance(60000);
  expect(local().itemTotalPrice).toBe(1.5);
  expect(written).not.toHaveBeenCalled();
  timerRules.session.customInitialSegmentMinutes = 30;
  runTransaction.mockImplementationOnce((_, run) => run({
    get: async () => ({ exists: () => true, data: () => ({ product, timerRules }) }),
    update: written
  }));
  online(true);
  window.dispatchEvent(new Event('online'));
  await advance(0);
  expect(JSON.parse(product)[0]).toMatchObject({ itemTotalPrice: 3, posTimer: null });
  expect(written).toHaveBeenCalledTimes(1);
});

test.each(['queue', 'transaction'])('local expiry does not wait on the %s while the browser reports online', async kind => {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  if (kind === 'queue') waitForPendingWrites.mockReturnValueOnce(blocked);
  else runTransaction.mockReturnValueOnce(blocked);
  localStorage.setItem(ref.id, product);
  timers.update(ref, product);
  await advance(60000);
  expect(local()).toMatchObject({ itemTotalPrice: 0.1, posTimer: null });
  expect(written).not.toHaveBeenCalled();
  product = '[]';
  release();
  await advance(1);
  expect(written).not.toHaveBeenCalled();
});

test('two deadlines still expire locally while the first upload is stuck', async () => {
  let release;
  waitForPendingWrites.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const second = { ...row, count: 'second', posTimer: { ...row.posTimer, absoluteEndTime: Date.now() + 120000 } };
  product = JSON.stringify([row, second]);
  localStorage.setItem(ref.id, product);
  timers.update(ref, product);
  await advance(60000);
  expect(local().posTimer).toBeNull();
  await advance(60000);
  expect(JSON.parse(localStorage.getItem(ref.id))[1].itemTotalPrice).toBe(0.2);
  release();
  await advance(0);
  expect(JSON.parse(product).map(item => item.itemTotalPrice)).toEqual([0.1, 0.2]);
});

test('leaving the store during a transaction read cancels settlement', async () => {
  let release;
  runTransaction.mockImplementationOnce((_, run) => run({
    get: () => new Promise(resolve => { release = resolve; }),
    update: written
  }));
  timers.update(ref, product);
  await advance(60000);
  timers.dispose();
  release({ exists: () => true, data: () => ({ product }) });
  await advance(0);
  expect(written).not.toHaveBeenCalled();
});
