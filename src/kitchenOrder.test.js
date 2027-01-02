import { writeBatch } from 'firebase/firestore';
import { sendKitchenOrder, trackKitchenWrite } from './kitchenOrder';

jest.mock('firebase/firestore', () => ({
  doc: (...args) => args.join('/'), collection: (...args) => args.join('/'), writeBatch: jest.fn()
}));

const item = { id: 'tea', count: '1', quantity: 2, itemTotalPrice: 6 };
const key = 'shop-A-isSent';
const original = JSON.stringify([item]);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(key, original);
});
afterEach(() => jest.restoreAllMocks());

test.each([[3, 'SendToKitchen'], [1, 'DeletedSendToKitchen']])(
  'two returns before acknowledgement only enqueue one %s-quantity change', (quantity, job) => {
    const batch = { set: jest.fn(), commit: jest.fn(() => new Promise(() => {})) };
    writeBatch.mockReturnValue(batch);
    const cart = [{ ...item, quantity, itemTotalPrice: quantity * 3 }];
    const send = () => sendKitchenOrder('db', 'user', 'shop', 'A', cart, rows => rows);
    send();
    send();
    expect(batch.commit).toHaveBeenCalledTimes(1);
    expect(batch.set).toHaveBeenCalledTimes(2);
    expect(batch.set.mock.calls[0][0]).toContain(job);
    expect(batch.set.mock.calls[0][1].data).toEqual([{ ...item, quantity: 1, itemTotalPrice: 3 }]);
    expect(batch.set.mock.calls[1][1].product).toBe(JSON.stringify(cart));
  }
);

test('a failed batch restores its baseline unless a newer send has replaced it', async () => {
  jest.spyOn(window, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  trackKitchenWrite(key, '[]', Promise.reject(new Error('rejected')));
  await Promise.resolve();
  expect(localStorage.getItem(key)).toBe(original);
  trackKitchenWrite(key, '[]', Promise.reject(new Error('rejected')));
  localStorage.setItem(key, '[{"quantity":4}]');
  await Promise.resolve();
  expect(localStorage.getItem(key)).toBe('[{"quantity":4}]');
});
