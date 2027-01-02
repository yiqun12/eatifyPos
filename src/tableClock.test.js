import { calibrateTableClock, tableNow } from './tableClock';
import { createTableTimers } from './sharedTableTimers';
import { runTransaction } from 'firebase/firestore';

jest.mock('firebase/firestore', () => ({ runTransaction: jest.fn(), waitForPendingWrites: jest.fn() }));
jest.mock('./cartRevision', () => ({
  readCart: key => globalThis.localStorage.getItem(key),
  cacheCart: (key, data) => globalThis.localStorage.setItem(key, data)
}));

test.each([120000, -120000])('server offset corrects a %i ms skew and reschedules an existing timer', async skew => {
  jest.useFakeTimers();
  const now = Date.now();
  jest.setSystemTime(now + skew);
  const ref = { id: 'clock-A', path: 'shop/Table/clock-A' };
  const product = JSON.stringify([{ id: 'clock', count: 'one', quantity: 1, isTableItem: true,
    itemTotalPrice: 5, posTimer: { timerSetAt: now, absoluteEndTime: now + 60000,
      action: 'Auto Checkout', hourlyRate: 5, billingRule: 'custom_rule' } }]);
  const timers = createTableTimers({}, jest.fn(), true);
  localStorage.setItem(ref.id, product);
  timers.update(ref, product);
  expect(calibrateTableClock(-skew)).toBe(true);
  timers.reschedule();
  expect(tableNow()).toBe(now);
  expect(calibrateTableClock(null)).toBe(false);
  jest.setSystemTime(Date.now() + 300000);
  jest.advanceTimersByTime(59999);
  expect(localStorage.getItem(ref.id)).toBe(product);
  expect(runTransaction).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  expect(JSON.parse(localStorage.getItem(ref.id))[0]).toMatchObject({ itemTotalPrice: 1.25, posTimer: null });
  timers.dispose();
  jest.useRealTimers();
});
