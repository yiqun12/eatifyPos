import { doc, getDocFromCache, getDocFromServer, writeBatch } from 'firebase/firestore';
import { confirmOpening, retryOpening, pendingOpening } from './openingConfirmation';
import { observeNumber, reconcileCounter } from './orderCounter';

// Bridge the short gap between the synchronous reservation and Firestore's
// durable local write. Only standalone openings qualify, never a settlement.
const prefix = store => 'posOpening:' + store.path + '/';

export function stageOpening(store, key, payload) {
  const marker = prefix(store) + payload.posOrder.id;
  try {
    localStorage.setItem(marker, JSON.stringify({ key, payload }));
    return marker;
  } catch { return null; }
}

// The server can accept the batch just before a disconnect. The same
// counter value is rejected on retry, so verify the original table write.
export async function commitOpening(batch, table, payload) {
  const order = payload.posOrder;
  const entry = confirmOpening(table, order);
  let result = order;
  try { await batch.commit(); }
  catch (error) {
    result = null;
    const canRetry = entry && pendingOpening(order.id) === entry.promise;
    if (entry) entry.rejected = true;
    if (error.code === 'permission-denied') {
      const snap = await getDocFromServer(table).catch(() => null);
      const saved = snap?.data();
      const rev = payload.posCartRevision;
      if (saved && !snap.metadata.hasPendingWrites && rev?.writer &&
          saved.posCartRevision?.writer === rev.writer && saved.posCartRevision.seq === rev.seq &&
          saved.posOrder?.id === payload.posOrder.id && saved.posOrder.number === payload.posOrder.number) {
        result = order;
        return;
      }
      if (canRetry && snap && rev && (!saved || saved.product === '[]')) {
        result = await retryOpening(table, payload, error);
        // The transaction already committed. A full local store cannot undo it.
        try {
          const name = 'posOrder:' + table.id;
          const local = JSON.parse(localStorage.getItem(name) || 'null');
          if (local?.id === order.id && local.origin === order.origin) {
            localStorage.setItem(name, JSON.stringify(result));
          }
        } catch { /* The table listener will also deliver the committed ticket. */ }
        return result;
      }
    }
    throw error;
  } finally {
    entry?.finish(result);
  }
}

export function trackOpening(store, order, pending, marker) {
  const clear = () => { if (marker) localStorage.removeItem(marker); };
  pending.then(clear, () => {
    clear();
    reconcileCounter(store, order);
  });
  // Do not wait for connectivity to discard the temporary copy.
  if (marker) getDocFromCache(doc(store, 'Orders', order.id)).then(snapshot => {
    if (snapshot.data()?.origin === order.origin) clear();
  }).catch(() => {});
}

export async function resumeOpenings(store) {
  const start = prefix(store);
  const markers = Object.keys(localStorage).filter(k => k.startsWith(start));
  if (!markers.length) return;
  const entries = [];
  for (const marker of markers) {
    try {
      const { key, payload } = JSON.parse(localStorage.getItem(marker));
      const order = payload.posOrder;
      if (marker !== start + order.id || !key.startsWith(store.id + '-') ||
          !Number.isSafeInteger(order.number) || order.number < 1) continue;
      entries.push({ marker, key, payload, order });
    } catch { /* Ignore damaged or already cleared entries. */ }
  }
  for (const { marker, key, payload, order } of entries.sort((a, b) => a.order.number - b.order.number)) {
    const { id, day, number } = order;
    const counter = doc(store, 'OrderCounters', day);
    const table = doc(store, 'Table', key);
    const last = (await getDocFromCache(counter).catch(() => null))?.data()?.last || 0;
    if (last >= number) {
      observeNumber(store, day, last);
      localStorage.removeItem(marker);
      continue;
    }
    const previous = (await getDocFromCache(table).catch(() => null))?.data();
    const local = JSON.parse(localStorage.getItem('posOrder:' + key) || 'null');
    if (last + 1 !== number || local?.id !== id || local.origin !== order.origin ||
        (previous && (previous.product !== '[]' || (previous.nextOrderId && previous.nextOrderId !== id)))) {
      window.alert('Interrupted opening. Check the table and Daily Revenue before continuing.');
      continue;
    }
    // Replay the exact opening batch. Never allocate a second number.
    const batch = writeBatch(store.firestore);
    batch.set(counter, { last: number }, { merge: true });
    batch.set(table, payload);
    batch.set(doc(store, 'Orders', id), {
      ...order, tableNum: key.slice(store.id.length + 1), state: 'Open'
    }, { merge: true });
    observeNumber(store, day, number);
    const pending = commitOpening(batch, table, payload);
    trackOpening(store, order, pending, marker);
    pending.catch(() => window.alert('Opening sync failed. Recheck the table before payment.'));
  }
}
