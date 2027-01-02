import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { getDocFromCache, getDocFromServer, writeBatch } from 'firebase/firestore';
import { useKitchenAction } from './useKitchenAction';

jest.mock('firebase/firestore', () => ({
  serverTimestamp: () => 'pending',
  doc: (...parts) => parts.join('/'), collection: (...parts) => parts.join('/'),
  writeBatch: jest.fn(), getDocFromCache: jest.fn(), getDocFromServer: jest.fn()
}));

jest.mock('./cartRevision', () => ({ readCart: key => global.localStorage.getItem(key) }));

const order = JSON.stringify([{ count: 'coffee', quantity: 1, itemTotalPrice: 4 }]);
const snapshot = product => ({
  exists: () => product !== undefined, data: () => ({ product }), metadata: { fromCache: false }
});
const next = jest.fn();
const commit = jest.fn();
function Counter({ table = 'A' }) {
  const run = useKitchenAction('db', 'user', 'shop', table, rows => rows);
  return <button onClick={() => run(next)}>Print</button>;
}
const click = () => fireEvent.click(screen.getByText('Print'));
const press = () => act(async () => { click(); });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('shop-A', order);
  jest.spyOn(window, 'confirm').mockReturnValue(false);
  jest.spyOn(window, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  getDocFromCache.mockRejectedValue(new Error('Not cached'));
  commit.mockImplementation(() => new Promise(() => {}));
  writeBatch.mockReturnValue({ set: jest.fn(), commit });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  jest.resetAllMocks();
});

test('a delayed listener does not turn a cached kitchen ticket into a new order', async () => {
  getDocFromCache.mockResolvedValue(snapshot(order));
  render(<Counter />);
  await press();
  expect(getDocFromServer).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  expect(localStorage.getItem('shop-A-isSent')).toBe(order);
  expect(next).toHaveBeenCalledTimes(1);
});

test('a confirmed first order queues once without waiting for the commit', async () => {
  getDocFromServer.mockResolvedValue(snapshot());
  render(<Counter />);
  await act(async () => { click(); click(); });
  expect(window.confirm).not.toHaveBeenCalled();
  expect(commit).toHaveBeenCalledTimes(1);
  expect(next).toHaveBeenCalledTimes(1);
});

test('offline cancel keeps the order, explicit approval queues once on the same device', async () => {
  jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  render(<Counter />);
  await press();
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('duplicate'));
  expect(localStorage.getItem('shop-A')).toBe(order);
  expect(localStorage.getItem('shop-A-isSent')).toBeNull();
  expect(next).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  window.confirm.mockReturnValue(true);
  await press();
  await press();
  expect(commit).toHaveBeenCalledTimes(1);
  expect(getDocFromServer).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledTimes(2);
});

test('an unreachable server offers a choice and late replies cannot trigger another ticket', async () => {
  jest.useFakeTimers();
  let resolve;
  getDocFromServer.mockReturnValue(new Promise(done => { resolve = done; }));
  render(<Counter />);
  await press();
  expect(window.confirm).not.toHaveBeenCalled();
  await act(async () => { jest.advanceTimersByTime(1500); });
  expect(window.confirm).toHaveBeenCalledTimes(1);
  await act(async () => { resolve(snapshot()); });
  expect(next).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});

test.each(['switch', 'cart', 'history'])('a pending kitchen check stops on %s change', async kind => {
  let resolve;
  getDocFromServer.mockReturnValue(new Promise(done => { resolve = done; }));
  const { rerender } = render(<Counter />);
  await press();
  if (kind === 'switch') rerender(<Counter table="B" />);
  if (kind === 'cart') localStorage.setItem('shop-A', '[]');
  if (kind === 'history') localStorage.setItem('shop-A-isSent', order);
  await act(async () => { resolve(snapshot()); });
  expect(commit).not.toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
});

test.each(['moved', 'corrupt'])('a %s order cannot create a whole-table ticket', async kind => {
  getDocFromCache.mockImplementation(async path =>
    path.includes('TableIsSent') ? snapshot(kind === 'corrupt' ? null : '[]')
      : snapshot(kind === 'moved' ? '[]' : order));
  render(<Counter />);
  await press();
  expect(window.alert).toHaveBeenCalledTimes(1);
  expect(commit).not.toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
});
