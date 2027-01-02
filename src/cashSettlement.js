import { collection, doc, getDoc, getDocFromCache, setDoc, runTransaction, waitForPendingWrites } from 'firebase/firestore';
import { commitCarts, readCart } from './cartRevision';
import { pendingHere, pendingMessage, closeTable } from './checkoutGuard';
import { keepOrder, currentOrder } from './serviceOrders';

// A refresh can interrupt the few milliseconds between pressing Collect and
// IndexedDB accepting the write. Keep this tab's cash-only batch until then.
// Reuse the same payment document on recovery. Never replay a card request.
const prefix = store => 'posCheckout:' + store.path + '/';

function submit(store, ref, payment, close, marker) {
  const key = store.id + '-' + payment.tableNum;
  const pending = commitCarts(store, payment.dateTime, [
    { key, product: '[]', sent: '[]', action: { close } }
  ], batch => batch.set(ref, payment));
  const clear = () => { if (marker) sessionStorage.removeItem(marker); };
  pending.then(clear, error => {
    clear();
    console.error('Checkout failed', error);
  });
  // Reading our own local write is enough. Waiting for the server blocks offline use.
  if (marker) getDocFromCache(ref).then(snap => { if (snap.exists()) clear(); }).catch(() => {});
}

// Partial cash payments also check the pending reader, but leave the table open.
const closing = new Set();

export async function settleCash(store, payment, close) {
  const key = store.id + '-' + payment.tableNum;
  const order = payment.posOrder;
  const product = readCart(key);
  const ref = doc(collection(store, 'success_payment'));
  const ticket = order?.id && doc(store, 'Orders', order.id);
  if (ticket && navigator.onLine === false && pendingHere(ticket)) {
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
  try {
    // Check Firestore connectivity before starting a transaction. A register
    // can have LAN access even while the Firestore client is offline.
    const snapshot = await getDoc(table);
    if (snapshot.metadata.fromCache) {
      if (pendingHere(ticket)) {
        window.alert(pendingMessage);
        return false;
      }
      if (readCart(key) !== product || currentOrder(key)?.id !== order.id) {
        window.alert('Table changed. Check the order before collecting.');
        return false;
      }
      submitLocal(store, ref, payment, close, product);
      return true;
    }
    if (snapshot.metadata.hasPendingWrites) await waitForPendingWrites(store.firestore);
    const nextOrderId = doc(table.parent).id;
    const accepted = await runTransaction(store.firestore, async tx => {
      // Firestore retries this read if a second register closes or edits the
      // table. Do not write to local storage or print inside the retry loop.
      const latest = (await tx.get(table)).data();
      if (!product || product === '[]' || latest?.posOrder?.id !== order.id ||
          latest.product !== product || readCart(key) !== product || currentOrder(key)?.id !== order.id) return false;
      const record = (await tx.get(ticket)).data();
      if (record?.pendingCard) throw new Error(pendingMessage);
      if (record?.state !== 'Open') return false;
      const date = payment.dateTime;
      tx.set(ref, payment);
      if (close) closeTable(tx, store, table, ticket, order, payment.tableNum, date, nextOrderId, close);
      else tx.update(ticket, { lastCashPart: ref.id });
      return true;
    });
    if (!accepted) window.alert('Table already closed or changed. No new payment recorded. Check Daily Revenue.');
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
  }
}

function submitLocal(store, ref, payment, close, product) {
  if (!close) {
    setDoc(ref, payment).catch(() => window.alert('Split payment not confirmed. Check Daily Revenue.'));
    return;
  }
  let marker;
  if (payment.posOrder) {
    try {
      const name = prefix(store) + ref.id;
      sessionStorage.setItem(name, JSON.stringify({ product, payment, close, savedAt: Date.now() }));
      marker = name;
    } catch {
      window.alert('Storage unavailable. Do not refresh before checkout finishes syncing.');
    }
  }
  submit(store, ref, payment, close, marker);
}

export async function resumeCash(store) {
  const start = prefix(store);
  for (const name of Object.keys(sessionStorage).filter(key => key.startsWith(start))) {
    try {
      const { product, payment, close, savedAt } = JSON.parse(sessionStorage.getItem(name));
      const ref = doc(store, 'success_payment', name.slice(start.length));
      const key = store.id + '-' + payment.tableNum;
      const table = (await getDocFromCache(doc(store, 'Table', key))).data();
      const saved = await getDocFromCache(ref).catch(() => null);
      if (saved?.exists()) {
        sessionStorage.removeItem(name);
      } else if (table?.posOrder?.id && table.posOrder.id === payment.posOrder.id &&
                 table.product === product && payment.uid === store.parent.parent.id &&
                 payment.store === store.id && Math.abs(Date.now() - savedAt) < 300000 &&
                 ((close === 'Closed' && payment.powerBy === 'Paid by Cash') ||
                  (close === 'Unpaid' && payment.powerBy === 'Unpaid'))) {
        keepOrder(key, table.posOrder);
        submit(store, ref, payment, close, name);
      } else throw new Error('Changed table');
    } catch {
      window.alert('Interrupted cash checkout. Check Daily Revenue and the table before collecting again.');
    }
  }
}
