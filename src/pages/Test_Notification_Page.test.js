import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { updateDoc } from 'firebase/firestore';
import { LanguageProvider, LanguageSelector } from '../Language';
import Notifications from './Test_Notification_Page';

jest.mock('../firebase/index', () => ({ db: {} }));
jest.mock('../context/userContext', () => ({ useUserContext: () => ({ user: { uid: 'tester' } }) }));
jest.mock('firebase/firestore', () => ({
  doc: (_, ...path) => path.join('/'),
  updateDoc: jest.fn()
}));

const order = orderId => ({ orderId, isConfirm: false, table: orderId });
const original = order('first-order');
const incoming = order('incoming-order');
const list = sortedData => (
  <Notifications storeID="shop" sortedData={sortedData} reviewVar={sortedData.length} />
);
const confirm = () => screen.getAllByRole('button', { name: 'Confirm' })[0];
const width = window.innerWidth;

// This project's jsdom lacks PointerEvent. Supply the fields Chrome sends.
function pointer(target, type) {
  const event = new MouseEvent(type, { bubbles: true, button: 0 });
  Object.assign(event, { pointerId: 1, isPrimary: true });
  fireEvent(target, event);
}

beforeEach(() => updateDoc.mockReset().mockResolvedValue(undefined));
afterEach(() => {
  window.innerWidth = width;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test.each([390, 1366])('a new first row cannot take a press at width %i', screenWidth => {
  window.innerWidth = screenWidth;
  const { rerender } = render(list([original]));
  const target = confirm();
  pointer(target, 'pointerdown');
  rerender(list([incoming, original]));
  expect(confirm()).toBe(target);
  pointer(target, 'pointerup');
  expect(confirm()).toBe(target);
  fireEvent.click(confirm());
  expect(updateDoc).toHaveBeenCalledTimes(1);
  expect(updateDoc).toHaveBeenCalledWith(
    'stripe_customers/tester/TitleLogoNameContent/shop/PendingDineInOrder/first-order',
    { isConfirm: true }
  );
  expect(confirm()).not.toBe(target);
});

test.each([390, 1366])('language changes keep the pressed order when a new row arrives at width %i', screenWidth => {
  window.innerWidth = screenWidth;
  jest.spyOn(navigator, 'language', 'get').mockReturnValue('zh-TW');
  const view = orders => (
    <LanguageProvider><LanguageSelector />{list(orders)}</LanguageProvider>
  );
  const { rerender } = render(view([original]));
  const target = screen.getByRole('button', { name: '确认' });
  pointer(target, 'pointerdown');
  rerender(view([incoming, original]));
  const language = screen.getByRole('combobox');
  fireEvent.change(language, { target: { value: 'en' } });
  expect(confirm()).toBe(target);
  fireEvent.change(language, { target: { value: 'auto' } });
  expect(screen.getByRole('button', { name: '确认' })).toBe(target);
  pointer(target, 'pointerup');
  fireEvent.click(target);
  expect(updateDoc).toHaveBeenCalledTimes(1);
  expect(updateDoc).toHaveBeenCalledWith(
    'stripe_customers/tester/TitleLogoNameContent/shop/PendingDineInOrder/first-order',
    { isConfirm: true }
  );
});

test.each(['cancel', 'blur', 'drag away'])('release the list without confirming on %s', action => {
  jest.useFakeTimers();
  const { rerender } = render(list([original]));
  const target = confirm();
  pointer(target, 'pointerdown');
  rerender(list([incoming, original]));
  expect(confirm()).toBe(target);
  if (action === 'cancel') pointer(target, 'pointercancel');
  if (action === 'blur') fireEvent.blur(window);
  if (action === 'drag away') {
    pointer(document.body, 'pointerup');
    act(() => { jest.advanceTimersByTime(700); });
  }
  expect(confirm()).not.toBe(target);
  expect(updateDoc).not.toHaveBeenCalled();
});

test('ignore the press if another register already confirmed the order', () => {
  const { rerender } = render(list([original]));
  const target = confirm();
  pointer(target, 'pointerdown');
  rerender(list([incoming]));
  expect(confirm()).toBe(target);
  fireEvent.click(target);
  expect(updateDoc).not.toHaveBeenCalled();
  expect(confirm()).not.toBe(target);
});

test('repeated activation cannot write twice while the first update is pending', () => {
  updateDoc.mockImplementationOnce(() => new Promise(() => {}));
  render(list([original]));
  fireEvent.click(confirm());
  fireEvent.click(confirm());
  expect(updateDoc).toHaveBeenCalledTimes(1);
});

test('report failed confirmation and allow retry', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const alert = jest.spyOn(window, 'alert').mockImplementation(() => {});
  updateDoc.mockRejectedValueOnce(new Error('request rejected'));
  render(list([original]));
  await act(async () => { fireEvent.click(confirm()); });
  expect(alert).toHaveBeenCalledWith(expect.stringContaining(original.orderId));
  fireEvent.click(confirm());
  expect(updateDoc).toHaveBeenCalledTimes(2);
});
