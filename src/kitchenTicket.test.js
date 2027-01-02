import { writeBatch } from 'firebase/firestore';
import { queueTicket, ticketChanges } from './kitchenTicket';

jest.mock('firebase/firestore', () => ({
  doc: (...args) => args.join('/'), collection: (...args) => args.join('/'), writeBatch: jest.fn()
}));

const tea = { id: 'tea', count: 'one', quantity: 1, itemTotalPrice: 3 };
const key = 'shop-A-isSent';
const send = (cart, cancelled) => queueTicket('db', 'user', 'shop', 'A', cart, rows => rows, cancelled);

test('re-adding the same choice does not cancel or print it again', () => {
  const rebuilt = { ...tea, count: 'two' };
  expect(ticketChanges([tea], [rebuilt])).toEqual([]);
  expect(ticketChanges([tea], [tea, rebuilt])).toEqual([['SendToKitchen', [rebuilt]]]);
  expect(ticketChanges([tea, rebuilt], [tea])).toEqual([['DeletedSendToKitchen', [rebuilt]]]);
});

test('changing a choice still cancels the previous preparation', () => {
  const cold = { ...tea, attributeSelected: { temperature: 'cold' } };
  expect(ticketChanges([tea], [cold])).toEqual([
    ['SendToKitchen', [cold]], ['DeletedSendToKitchen', [tea]]
  ]);
});

test('timer removal cancels just that sent session before the next send', () => {
  const first = { ...tea, isTableItem: true }, other = { ...first, count: 'two' };
  localStorage.setItem(key, JSON.stringify([first, other]));
  const batch = { set: jest.fn(), commit: () => new Promise(() => {}) };
  writeBatch.mockReturnValue(batch);
  send([other, tea], first);
  expect(batch.set.mock.calls[0][1].data).toEqual([first]);
  expect(JSON.parse(localStorage.getItem(key))).toEqual([other]);
  send([other, tea]);
  send([other, tea]);
  expect(batch.set.mock.calls[2][1].data).toEqual([tea]);
  expect(writeBatch).toHaveBeenCalledTimes(2);
});

test('a failed send rolls back its own kitchen record', async () => {
  localStorage.setItem(key, '[]');
  const alert = jest.spyOn(window, 'alert').mockImplementation(() => {});
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  writeBatch.mockReturnValue({ set: jest.fn(), commit: () => Promise.reject(new Error('denied')) });
  send([tea]);
  await Promise.resolve();
  expect(localStorage.getItem(key)).toBe('[]');
  expect(alert).toHaveBeenCalledTimes(1);
  alert.mockRestore();
  error.mockRestore();
});
