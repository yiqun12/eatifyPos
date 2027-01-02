import { collection, doc } from 'firebase/firestore';
import { commitCarts, readCart } from './cartRevision';
import { currentOrder } from './serviceOrders';
import { clearCheckout, stageCheckout, trackCheckout, resumeCheckouts } from './checkoutRecovery';

function submit(store, ref, payment, close, marker) {
  const key = store.id + '-' + payment.tableNum;
  const pending = commitCarts(store, payment.dateTime, [
    { key, product: '[]', sent: '[]', action: { close } }
  ], batch => batch.set(ref, payment));
  trackCheckout(marker, ref, pending);
  pending.catch(error => console.error('Checkout failed', error));
}

const closing = new Set();

export async function settleCash(store, payment, close) {
  const key = store.id + '-' + payment.tableNum;
  if (closing.has(key)) return false;
  closing.add(key);
  const order = payment.posOrder;
  const product = readCart(key);
  const ref = doc(collection(store, 'success_payment'));
  let marker = stageCheckout(store, ref, payment, close, product);
  try {
    if (marker?.ready) {
      await marker.ready;
      if (readCart(key) !== product || currentOrder(key)?.id !== order.id) {
        window.alert('Table changed. Check the order before collecting.');
        return false;
      }
    }
    submit(store, ref, payment, close, marker);
    marker = null;
    return true;
  } catch (error) {
    console.error('Checkout preparation failed', error);
    window.alert('Checkout not confirmed. Check Daily Revenue and the table before collecting again.');
    return false;
  } finally {
    closing.delete(key);
    clearCheckout(marker);
  }
}

export const resumeCash = store => resumeCheckouts(store, submit);
