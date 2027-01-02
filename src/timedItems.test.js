import { canCloseAfterCard, billingSettings, expireRow, paymentAllowed, running, startTiming } from './timedItems';
import { BILLING_RULES, calculatePriceForBillingRule } from './billingRules';
import { groupAndSumItems } from './cartLine';

beforeEach(() => localStorage.clear());

const row = (minutes = 10, action = 'Auto Checkout') => ({
  id: 'pool', count: 'one', quantity: 1, isTableItem: true,
  attributeSelected: { '开台商品': ['开台时间-1000'] },
  posTimer: startTiming(60, billingSettings(BILLING_RULES.RULE_5), action, minutes)
});

test('a delayed wake uses the scheduled duration and the latest saved rate rule', () => {
  const item = row();
  const { dueAt } = item.posTimer;
  expect(expireRow(item, dueAt - 1)).toBe(item);
  expect(expireRow(item, dueAt + 3600000).subtotal).toBe(10);
  Object.assign(item.posTimer, billingSettings(BILLING_RULES.RULE_1));
  const ended = expireRow({ ...item, quantity: 2 }, dueAt + 3600000);
  expect(ended).toMatchObject({ subtotal: 60, itemTotalPrice: 120, posTimer: null });
  expect(expireRow(ended, dueAt)).toBe(ended);
  expect(running('s', ended)).toBe(false);
});

test.each(Object.values(BILLING_RULES))('scheduled and manual prices agree for %s', rule => {
  for (const minutes of [1, 30, 31, 40, 41, 59, 60, 61, 75, 76, 90, 120, 121]) {
    const item = row(minutes);
    Object.assign(item.posTimer, billingSettings(rule, 30, 10, 20));
    const manual = calculatePriceForBillingRule(minutes, 60, rule,
      { firstBlockDuration: 30, initialSegmentMinutes: 10, subsequentSegmentMinutes: 20 });
    expect(expireRow(item, item.posTimer.dueAt).subtotal).toBe(manual);
  }
});

test('invalid segments cannot be saved', () => {
  for (const value of ['', -1, 0, 0.5, 'invalid']) {
    expect(billingSettings(BILLING_RULES.CUSTOM_RULE, 30, value, 10)).toBeNull();
  }
});

test('a second register sees the running state but cannot automatically close the row', () => {
  const item = row();
  localStorage.clear();
  expect(running('s', item)).toBe(true);
  expect(expireRow(item, item.posTimer.dueAt)).toBe(item);
});

test('continue billing only disarms the reminder', () => {
  const item = row(5, 'Continue Billing');
  const result = expireRow(item, item.posTimer.dueAt);
  expect(result.posTimer.startedAt).toBe(item.posTimer.startedAt);
  expect(result.posTimer.dueAt).toBeUndefined();
  expect(running('s', result)).toBe(true);
});

test('identical timed items do not collapse on transfer', () => {
  const first = row();
  expect(groupAndSumItems([first, { ...first, count: 'two' }])).toHaveLength(2);
});

test('legacy local timing is recognized and an explicitly closed item stays closed', () => {
  const legacy = { ...row(), posTimer: undefined };
  localStorage.setItem('s-pool-one-isSent_startTime', '1000');
  expect(running('s', legacy)).toBe(true);
  expect(running('s', { ...legacy, posTimer: null })).toBe(false);
});

test('card and split checkout reject stale, empty and active carts', () => {
  const alert = jest.spyOn(window, 'alert').mockImplementation(() => {});
  const initial = JSON.stringify([{ id: 'tea' }]);
  expect(paymentAllowed('s', initial, initial)).toBe(true);
  expect(paymentAllowed('s', '[]')).toBe(false);
  expect(paymentAllowed('s', JSON.stringify([row()]))).toBe(false);
  expect(paymentAllowed('s', JSON.stringify([{ id: 'beer' }]), initial)).toBe(false);
  expect(alert).toHaveBeenCalledTimes(3);
  alert.mockRestore();
});

test('a successful reader response cannot clear a timer added during card processing', () => {
  const alert = jest.spyOn(window, 'alert').mockImplementation(() => {});
  const order = JSON.stringify([{ id: 'tea' }]);
  expect(canCloseAfterCard(order, order)).toBe(true);
  expect(canCloseAfterCard(JSON.stringify([{ id: 'tea' }, row()]), order)).toBe(false);
  expect(alert).toHaveBeenCalledWith(expect.stringContaining('payment received'));
  alert.mockRestore();
});
