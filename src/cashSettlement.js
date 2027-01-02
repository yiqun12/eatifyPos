import { collection, doc } from 'firebase/firestore';
import { commitCarts, readCart } from './cartRevision';
import { stageCheckout, trackCheckout, resumeCheckouts } from './checkoutRecovery';

function submit(store, ref, payment, close, marker) {
  const key = store.id + '-' + payment.tableNum;
  const pending = commitCarts(store, payment.dateTime, [
    { key, product: '[]', sent: '[]', action: { close } }
  ], batch => batch.set(ref, payment));
  trackCheckout(marker, ref, pending);
  pending.catch(error => console.error('Checkout failed', error));
}

export function settleCash(store, payment, close) {
  const ref = doc(collection(store, 'success_payment'));
  const marker = stageCheckout(store, ref, payment, close, readCart(store.id + '-' + payment.tableNum));
  submit(store, ref, payment, close, marker);
}

export const resumeCash = store => resumeCheckouts(store, submit);
