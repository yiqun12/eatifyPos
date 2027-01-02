import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { onSnapshot } from 'firebase/firestore';
import { clearPaidTable } from '../clearPaidTable';
import PaymentRegular from './PaymentRegular';
import PaymentSplit from './PaymentSplit';

jest.mock('../firebase/index', () => ({ db: 'db' }));
jest.mock('../context/userContext', () => ({ useUserContext: () => ({ user: { uid: 'test' } }) }));
jest.mock('../cartRevision', () => ({ readCart: () => '[]' }));
jest.mock('../clearPaidTable', () => ({ clearPaidTable: jest.fn() }));
jest.mock('firebase/compat/app', () => ({
  functions: () => ({ httpsCallable: () => async () => ({ data: { id: 'test-intent' } }) })
}));
jest.mock('firebase/firestore', () => ({
  doc: jest.fn(), collection: (...args) => args.pop(), query: (ref, id) => id,
  where: (field, op, value) => value, onSnapshot: jest.fn()
}));

test.each([
  [PaymentRegular, 7, true], [PaymentSplit, 7, true], [PaymentSplit, 3, false]
])('clears only on full payment and handles a replayed success once (%p, %i)', async (Reader, subtotal, full) => {
  localStorage.clear();
  localStorage.setItem('splitSubtotalCurrentPrice', '0');
  localStorage.setItem('splitSubtotalTotalPrice', '7');
  localStorage.setItem('shop-A-isSent_startTime', '1');
  let notify;
  onSnapshot.mockImplementation((source, option, callback) => {
    if (source === 'terminals') option({ docs: [{ id: 'test', data: () => ({
      date: '2026-01-01', readerId: 'test-reader'
    }) }] });
    if (source === 'test-intent') notify = callback;
    return jest.fn();
  });
  const setter = jest.fn();
  const paid = jest.fn();
  render(<Reader storeID="shop" selectedTable="A" chargeAmount={subtotal} totalPrice={subtotal}
    setReceived={setter} setIsPaymentClick={setter} setTips={setter} setDiscount={setter}
    setExtra={setter} setProducts={setter} setInputValue={setter} subtotal={subtotal}
    setIsPaidArray={paid} checkout_JSON={[]} containerId="first" />);
  await act(async () => { fireEvent.click(document.getElementById('create-payment-button')); });
  act(() => notify({ docs: [] }));
  expect(clearPaidTable).not.toHaveBeenCalled();
  const success = { docs: [{ data: () => ({ id: 'test-intent' }) }] };
  act(() => { notify(success); notify(success); });
  if (Reader === PaymentSplit) {
    expect(paid).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('splitSubtotalCurrentPrice')).toBe(String(subtotal));
  }
  expect(clearPaidTable).toHaveBeenCalledTimes(full ? 1 : 0);
  if (full) expect(clearPaidTable).toHaveBeenCalledWith('db', 'test', 'shop', 'A');
  expect(localStorage.getItem('shop-A-isSent_startTime')).toBe(full ? null : '1');
});
