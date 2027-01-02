import { runTransaction, waitForPendingWrites } from 'firebase/firestore';
import { createTableTimers } from './sharedTableTimers';
import { tableRunning } from './tableTimer';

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

test.each(['settled', 'paid', 'replaced', 'other rule'])(
  'a disconnected rule edit cannot overwrite a %s opening after reload', async scenario => {
    online(false);
    localStorage.setItem(ref.id, product);
    timers.changeRule(ref, row, rule);
    expect(local().posTimer.billingRule).toBe('custom_rule');
    expect(runTransaction).not.toHaveBeenCalled();
    timers.dispose();
    timers = createTableTimers({}, jest.fn());
    localStorage.setItem(ref.id, product);
    timers.update(ref, product);
    expect(local().posTimer.billingRule).toBe('custom_rule');

    if (scenario === 'settled') product = JSON.stringify([{ ...row, posTimer: null, itemTotalPrice: 4.5 }]);
    if (scenario === 'paid') product = '[]';
    if (scenario === 'replaced') product = JSON.stringify([{ ...row, count: 'other' }]);
    if (scenario === 'other rule') product = JSON.stringify([{ ...row,
      posTimer: { ...row.posTimer, ruleVersion: 'peer' } }]);
    online(true);
    window.dispatchEvent(new Event('online'));
    await advance(0);
    expect(runTransaction).toHaveBeenCalledTimes(1);
    expect(written).not.toHaveBeenCalled();
    expect(Object.keys(localStorage)).toEqual([ref.id]);
  });

test('a rule edit preserves a concurrent addition and the original deadline', async () => {
  localStorage.setItem(ref.id, product);
  product = JSON.stringify([row, { id: 'tea' }]);
  timers.changeRule(ref, row, rule);
  await advance(0);
  expect(JSON.parse(product)).toEqual([expect.objectContaining({
    posTimer: expect.objectContaining({ ...rule, absoluteEndTime: row.posTimer.absoluteEndTime })
  }), { id: 'tea' }]);
  expect(written).toHaveBeenCalledTimes(1);
  expect(Object.keys(localStorage)).toEqual([ref.id]);
});

test('latest disconnected rule wins, even if the first rule is already on the server', async () => {
  online(false);
  localStorage.setItem(ref.id, product);
  timers.changeRule(ref, row, rule);
  product = localStorage.getItem(ref.id);
  timers.changeRule(ref, local(), { ...rule, customInitialSegmentMinutes: 30 });
  await advance(60000);
  expect(local().itemTotalPrice).toBe(3);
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

test('a stuck rule sync cannot delay expiry and a late release uses the edited rule', async () => {
  let release;
  waitForPendingWrites.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  localStorage.setItem(ref.id, product);
  timers.changeRule(ref, row, rule);
  await advance(60000);
  expect(local()).toMatchObject({ itemTotalPrice: 1.5, posTimer: null });
  release();
  await advance(0);
  await advance(0);
  expect(JSON.parse(product)[0]).toMatchObject({ itemTotalPrice: 1.5, posTimer: null });
});

test('leaving the store during a transaction read does not discard an unsent edit', async () => {
  let release;
  runTransaction.mockImplementationOnce((_, run) => run({
    get: () => new Promise(resolve => { release = resolve; }),
    update: written
  }));
  localStorage.setItem(ref.id, product);
  timers.changeRule(ref, row, rule);
  await advance(0);
  timers.dispose();
  release({ exists: () => true, data: () => ({ product }) });
  await advance(0);
  expect(written).not.toHaveBeenCalled();
  timers = createTableTimers({}, jest.fn());
  localStorage.setItem(ref.id, product);
  timers.update(ref, product);
  await advance(0);
  expect(JSON.parse(product)[0].posTimer.billingRule).toBe('custom_rule');
});
