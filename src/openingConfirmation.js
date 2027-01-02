import { doc, getDoc, runTransaction } from 'firebase/firestore';
import { observeNumber } from './orderCounter';

// Hide a provisional number until the server accepts it or the SDK confirms
// the register is offline. A slow response alone is not proof of a disconnect.
const pending = new Map();
const listeners = new Set();
const notify = () => listeners.forEach(listener => listener());
export function subscribeOpenings(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const pendingOpening = id => pending.get(id)?.promise;
export const openingTable = key => Array.from(pending.values()).some(entry => entry.key === key);

export function confirmOpening(table, order) {
  if (!order.number || typeof window === 'undefined' || !window.addEventListener ||
      navigator.onLine === false || !table.parent?.parent) return;
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  const entry = { promise, key: table.id, rejected: false, finish };
  function finish(result) {
    if (pending.get(order.id) !== entry) return;
    pending.delete(order.id);
    window.removeEventListener('offline', offline);
    clearTimeout(probe);
    resolve(result);
    notify();
  }
  function offline() {
    if (!entry.rejected) finish(order);
  }
  const probe = setTimeout(async () => {
    try {
      const snap = await getDoc(table);
      if (snap.metadata.fromCache) offline();
    } catch (error) {
      if (error.code === 'unavailable') offline();
    }
  }, 800);
  window.addEventListener('offline', offline);
  pending.set(order.id, entry);
  notify();
  return entry;
}

// The first batch was rejected. Only retry a collision before the number
// has been released to the cashier, and never replace another party.
export async function retryOpening(table, payload, error) {
  const store = table.parent.parent;
  const { posOrder: order, posCartRevision: revision } = payload;
  const counter = doc(store, 'OrderCounters', order.day);
  const ticket = doc(store, 'Orders', order.id);
  const confirmed = await runTransaction(store.firestore, async tx => {
    const [seat, record, sequence] = await Promise.all([table, ticket, counter].map(ref => tx.get(ref)));
    const previous = seat.data();
    const last = sequence.data()?.last;
    if (record.exists() || (previous && (previous.product !== '[]' || previous.posOrder ||
        (previous.nextOrderId && previous.nextOrderId !== order.id))) ||
        !Number.isSafeInteger(last + 1) || last < order.number ||
        localStorage.getItem('posCartPending:' + table.id) !== revision.writer + ':' + revision.seq) throw error;
    const next = { ...order, number: last + 1 };
    tx.set(counter, { last: next.number });
    tx.set(table, { ...payload, posOrder: next });
    tx.set(ticket, { ...next, tableNum: table.id.slice(store.id.length + 1), state: 'Open' });
    return next;
  });
  observeNumber(store, order.day, confirmed.number);
  return confirmed;
}
