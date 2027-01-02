import { paymentAllowed, canCloseAfterCard } from './paymentGuard';

const row = () => ({ id: 'pool', count: 'one', isTableItem: true,
  posTimer: { timerSetAt: 1000, hourlyRate: 60, billingRule: 'exact_minute' } });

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

test('a settled shared timer supersedes a leftover local marker from a legacy register', () => {
  const alert = jest.spyOn(window, 'alert').mockImplementation(() => {});
  const key = 's-pool-one-isSent_startTime';
  localStorage.setItem(key, '1000');
  try {
    expect(paymentAllowed('s', JSON.stringify([{ ...row(), posTimer: undefined }]))).toBe(false);
    expect(paymentAllowed('s', JSON.stringify([{ ...row(), posTimer: null }]))).toBe(true);
    expect(alert).toHaveBeenCalledTimes(1);
  } finally {
    localStorage.removeItem(key);
    alert.mockRestore();
  }
});
