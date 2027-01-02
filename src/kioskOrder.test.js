import { runTransaction } from 'firebase/firestore';
import { finishKioskOrder } from './kioskOrder';

jest.mock('firebase/firestore', () => ({
  serverTimestamp: () => 'pending',
  doc: (...args) => args.join('/'), runTransaction: jest.fn()
}));

test('replaying a successful payment cannot reprint or reset a confirmed notification', async () => {
  const records = new Map();
  const set = jest.fn((path, data) => records.set(path, data));
  runTransaction.mockImplementation((db, action) => action({
    get: path => ({ exists: () => records.has(path) }), set
  }));
  const finish = () => finishKioskOrder('db', 'user', 'shop', 'payment', {
    date: 'now', localDate: 'today', table: 'A', amount: 3, items: [{ name: 'Tea' }], serviceFee: 0
  });
  await finish();
  const prefix = 'db/stripe_customers/user/TitleLogoNameContent/shop/';
  expect(records.get(prefix + 'SendToKitchen/payment')).toMatchObject({ selectedTable: 'A' });
  expect(records.get(prefix + 'CustomerReceipt/payment')).toMatchObject({ total: 3 });
  expect(records.get(prefix + 'MerchantReceipt/payment')).toMatchObject({ total: 3 });
  const notification = records.get(prefix + 'PendingDineInOrder/payment');
  expect(notification.isConfirm).toBe(false);
  notification.isConfirm = true;
  await finish();
  expect(set).toHaveBeenCalledTimes(4);
  expect(notification.isConfirm).toBe(true);
});
