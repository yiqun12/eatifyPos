import { collection, doc, getDoc, setDoc, writeBatch, runTransaction, waitForPendingWrites } from 'firebase/firestore';
import { commitCarts, readCart } from './cartRevision';
import { pendingHere, pendingMessage, closeTable, forgetPending } from './checkoutGuard';
import { currentOrder } from './serviceOrders';
import { stageCheckout, trackCheckout, resumeCheckouts, clearCheckout, requireOnlineRecovery } from './checkoutRecovery';

function submit(store, ref, payment, close, marker) {
  const key = store.id + '-' + payment.tableNum;
  const ticket = payment.posOrder?.id && doc(store, 'Orders', payment.posOrder.id);
  const previous = ticket && pendingHere(ticket);
  const pending = commitCarts(store, payment.dateTime, [
    { key, product: '[]', sent: '[]', action: { close } }
  ], batch => batch.set(ref, payment));
  if (previous) pending.then(() => forgetPending(ticket, previous), () => {});
  trackCheckout(marker, ref, pending);
  pending.catch(error => console.error('Checkout failed', error));
}

// Keep the duplicate-click guard independent of the chosen payment method.
const closing = new Set();

export async function settleCash(store, payment, close) {
  const key = store.id + '-' + payment.tableNum;
  const order = payment.posOrder;
  const product = readCart(key);
  const ref = doc(collection(store, 'success_payment'));
  const ticket = order?.id && doc(store, 'Orders', order.id);
  const unpaid = close === 'Unpaid';
  if (unpaid && ticket && navigator.onLine === false && pendingHere(ticket)) {
    window.alert(pendingMessage);
    return false;
  }
  if (!ticket || navigator.onLine === false) {
    submitLocal(store, ref, payment, close, product);
    return true;
  }

  const table = doc(store, 'Table', key);
  if (closing.has(table.path)) return false;
  closing.add(table.path);
  // Persist before the first network read. Reuse this exact receipt ID if
  // the SDK discovers that this register is actually offline.
  let marker = stageCheckout(store, ref, payment, close, product);
  try {
    // Check Firestore connectivity before starting a transaction. A register
    // can have LAN access even while the Firestore client is offline.
    const snapshot = await getDoc(table);
    if (snapshot.metadata.fromCache) {
      if (unpaid && pendingHere(ticket)) {
        window.alert(pendingMessage);
        return false;
      }
      if (readCart(key) !== product || currentOrder(key)?.id !== order.id) {
        window.alert('Table changed. Check the order before collecting.');
        return false;
      }
      submitLocal(store, ref, payment, close, product, marker);
      marker = null; // Firestore now owns the local batch.
      return true;
    }
    if (snapshot.metadata.hasPendingWrites) await waitForPendingWrites(store.firestore);
    const nextOrderId = doc(table.parent).id;
    requireOnlineRecovery(marker);
    const previous = pendingHere(ticket);
    const accepted = await runTransaction(store.firestore, async tx => {
      // Firestore retries this read if a second register closes or edits the
      // table. Do not write to local storage or print inside the retry loop.
      const latest = (await tx.get(table)).data();
      if (!product || product === '[]' || latest?.posOrder?.id !== order.id ||
          latest.product !== product || readCart(key) !== product || currentOrder(key)?.id !== order.id) return false;
      const record = (await tx.get(ticket)).data();
      if (unpaid && record?.pendingCard) throw new Error(pendingMessage);
      if (record?.state !== 'Open') return false;
      const date = payment.dateTime;
      tx.set(ref, payment);
      if (close) closeTable(tx, store, table, ticket, order, payment.tableNum, date, nextOrderId, close);
      else tx.update(ticket, { lastCashPart: ref.id, pendingCard: null });
      return true;
    });
    if (accepted) forgetPending(ticket, previous);
    else window.alert('Table already closed or changed. No new payment recorded. Check Daily Revenue.');
    return accepted;
  } catch (error) {
    // Never issue another write on an uncertain transaction result.
    if (error.message === pendingMessage) {
      window.alert(pendingMessage);
      return false;
    }
    console.error('Checkout confirmation failed', error);
    window.alert('Checkout not confirmed. Check Daily Revenue and the table before collecting again.');
    return false;
  } finally {
    closing.delete(table.path);
    clearCheckout(marker);
  }
}

function submitLocal(store, ref, payment, close, product, marker = stageCheckout(store, ref, payment, close, product)) {
  if (!close) {
    const ticket = payment.posOrder?.id && doc(store, 'Orders', payment.posOrder.id);
    const previous = ticket && pendingHere(ticket);
    const failed = () => window.alert('Split payment not confirmed. Check Daily Revenue.');
    if (previous) {
      const batch = writeBatch(store.firestore);
      batch.set(ref, payment);
      batch.update(ticket, { lastCashPart: ref.id, pendingCard: null });
      batch.commit().then(() => forgetPending(ticket, previous), failed);
    } else setDoc(ref, payment).catch(failed);
    return;
  }
  submit(store, ref, payment, close, marker);
}

export const resumeCash = store => resumeCheckouts(store, submit);
