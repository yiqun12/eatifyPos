import { doc, getDoc, getDocFromCache, runTransaction } from 'firebase/firestore';
import { pendingHere, forgetPending } from './checkoutGuard';
import { readCart } from './cartRevision';
import { currentOrder, keepOrder } from './serviceOrders';

const prefix = store => 'posCheckout:' + store.path + '/';
const running = new WeakMap();
function active(storage) {
  if (!running.has(storage)) running.set(storage, new Set());
  return running.get(storage);
}
const review = 'Interrupted checkout. Check Daily Revenue and the table before collecting again.';

// Persist the original document ID synchronously before the first async
// operation. The browser can still report online after losing the network.
export function stageCheckout(store, ref, payment, close, product) {
  if (!payment.posOrder?.id || !validClose(payment, close)) return;
  const name = prefix(store) + ref.id;
  try {
    const superseded = close === 'Closed' && pendingHere(doc(store, 'Orders', payment.posOrder.id));
    localStorage.setItem(name, JSON.stringify({ product, payment, close, savedAt: Date.now(), superseded }));
    active(localStorage).add(name);
    return { storage: localStorage, name };
  } catch {
    window.alert('Storage unavailable. Do not close the POS until checkout has synced.');
  }
}

// Once a transaction might have reached the server, only the server can
// distinguish a committed receipt from a checkout that needs recovery.
export function requireOnlineRecovery(marker) {
  if (!marker) return;
  const { storage, name } = marker;
  const value = JSON.parse(storage.getItem(name));
  if (!value) throw new Error('Checkout marker changed');
  storage.setItem(name, JSON.stringify({ ...value, requireServer: true }));
}

export function clearCheckout(marker) {
  if (!marker) return;
  active(marker.storage).delete(marker.name);
  marker.storage.removeItem(marker.name);
}

export function trackCheckout(marker, ref, pending) {
  if (!marker) return;
  active(marker.storage).add(marker.name);
  // The payment and the empty table are in the same Firestore batch.
  // Once IndexedDB contains this exact payment, Firestore owns its retry.
  pending.then(() => clearCheckout(marker), () => clearCheckout(marker));
  getDocFromCache(ref).then(snap => {
    if (snap.exists()) clearCheckout(marker);
  }).catch(() => {});
}

function validClose(payment, close) {
  return (close === 'Closed' && payment.powerBy === 'Paid by Cash') ||
    (close === 'Unpaid' && payment.powerBy === 'Unpaid');
}

// When another till may have taken over, verify the party and the original
// payment atomically. Never fall back to a batch after starting a transaction.
async function recoverOnline(store, table, ref, payment, product, close, superseded) {
  const order = payment.posOrder;
  const ticket = doc(store, 'Orders', order.id);
  const nextOrderId = doc(table.parent).id;
  await runTransaction(store.firestore, async tx => {
    const [saved, seat, summary] = await Promise.all([ref, table, ticket].map(r => tx.get(r)));
    if (saved.exists()) return;
    const latest = seat.data();
    const record = summary.data();
    if (latest?.posOrder?.id !== order.id || latest.product !== product ||
        latest.posOrder.number !== order.number || latest.posOrder.origin !== order.origin ||
        record?.state !== 'Open' || record.tableNum !== payment.tableNum ||
        (record.pendingCard && (close !== 'Closed' || !superseded || record.pendingCard.id !== superseded))) {
      throw new Error('Changed order');
    }
    const date = payment.dateTime;
    tx.set(ref, payment);
    tx.set(doc(store, 'TableIsSent', table.id + '-isSent'), { date, product: '[]' });
    tx.set(table, { date, product: '[]', nextOrderId });
    tx.update(ticket, { state: close, closedAt: date, pendingCard: null });
  });
  forgetPending(ticket, superseded);
}

export async function resumeCheckouts(store, submit) {
  const start = prefix(store);
  // Existing tabs may still have a pre-upgrade session marker.
  for (const storage of [localStorage, sessionStorage]) {
    for (const name of Object.keys(storage).filter(k => k.startsWith(start))) {
      if (active(storage).has(name)) continue;
      const marker = { storage, name };
      active(storage).add(name);
      let tableNum;
      try {
        const raw = storage.getItem(name);
        if (!raw) { active(storage).delete(name); continue; }
        const { product, payment, close, savedAt, requireServer, superseded } = JSON.parse(raw);
        if (!payment.posOrder?.id || !validClose(payment, close) ||
            payment.uid !== store.parent.parent.id || payment.store !== store.id ||
            !product || product === '[]') throw new Error('Invalid checkout');
        tableNum = payment.tableNum;
        const ref = doc(store, 'success_payment', name.slice(start.length));
        const key = store.id + '-' + payment.tableNum;
        const seat = doc(store, 'Table', key);
        const [cached, saved] = await Promise.all([
          getDocFromCache(seat).catch(() => null),
          getDocFromCache(ref).catch(() => null)
        ]);
        if (saved?.exists()) { clearCheckout(marker); continue; }
        if (storage.getItem(name) !== raw) { active(storage).delete(name); continue; }
        const table = cached?.data();
        const current = currentOrder(key);
        const rows = readCart(key);
        if (table?.posOrder?.id !== payment.posOrder.id || table.product !== product ||
            table.posOrder.origin !== payment.posOrder.origin || table.posOrder.number !== payment.posOrder.number ||
            (current && current.id !== payment.posOrder.id) ||
            (rows && rows !== '[]' && rows !== product) ||
            !Number.isFinite(savedAt)) {
          throw new Error('Review required');
        }
        if (navigator.onLine && (requireServer || !cached.metadata?.hasPendingWrites)) {
          const latest = await getDoc(seat);
          if (!latest.metadata.fromCache) {
            await recoverOnline(store, seat, ref, payment, product, close, superseded);
            clearCheckout(marker);
            continue;
          }
        }
        const pending = pendingHere(doc(store, 'Orders', payment.posOrder.id));
        if (requireServer || (pending && (close !== 'Closed' || pending !== superseded))) {
          throw new Error('Online verification required');
        }
        // The local cart may already show the optimistic clear. Restore
        // the identity just for the original close, never issue a new ID.
        keepOrder(key, table.posOrder);
        submit(store, ref, payment, close, marker);
      } catch {
        active(storage).delete(name);
        window.alert(tableNum ? 'Table ' + tableNum + ' — ' + review : review);
      }
    }
  }
}
