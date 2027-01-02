// Table is mutable. A service order survives a move, partial payments and the 05:00 boundary.
import { arrayUnion, doc, getDoc, getDocFromCache, runTransaction, updateDoc, writeBatch } from 'firebase/firestore';
import moment from 'moment-timezone';
import { revenueDayKey } from './revenueDates';

const zones = new Map();
const issuing = new Map();
const queues = new Map();
const recovery = new Map();
const volatile = new Map();
export function setOrderZone(store, zone) { zones.set(store, zone); }

const slot = key => 'posOrder:' + key;
export function storedOrder(key) {
  if (volatile.has(key)) return volatile.get(key);
  try { return JSON.parse(localStorage.getItem(slot(key))); } catch { return null; }
}

export function currentOrder(key) {
  const value = storedOrder(key);
  return value?.id ? value : null;
}

// All registers observing the same empty table use the same identifier for
// its next party. Pre-upgrade tables lack a seed, so use their last reset.
export function keepOrder(key, order, data) {
  if (!order && data?.product === '[]') {
    order = { nextId: data.nextOrderId || 'initial-' + encodeURIComponent(key) + '-' + (data.date || '0') };
  }
  try {
    if (order) localStorage.setItem(slot(key), JSON.stringify(order));
    else localStorage.removeItem(slot(key));
    volatile.delete(key);
  } catch { volatile.set(key, order || null); }
}

export function orderFields(key) {
  const order = currentOrder(key);
  return order ? { posOrder: order } : {};
}

export function newOrder(id, openedAt, zone) {
  const day = revenueDayKey(openedAt, zone);
  return { id, openedAt, day: moment(day, 'M/D/YY').format('YYYY-MM-DD') };
}

export const numberOf = o => o?.localNumber || o?.number;
export function orderLabel(order, day) {
  const n = numberOf(order);
  if (!n) return '';
  const prefix = order.day && day && day !== order.day ? order.day.slice(5).replace('-', '/') + ' ' : '';
  return prefix + '#' + String(n).padStart(3, '0');
}

// One offline register per store. Keep the preceding business day too:
// a network timeout for a 04:59 opening can finish after the 05:00 rollover.
function offlineSequence(store, day, observed) {
  const key = 'posOfflineNumbers:' + store.path;
  const days = JSON.parse(localStorage.getItem(key) || '{}');
  const last = days[day] ?? 0;
  if (!Number.isSafeInteger(last) || last < 0) throw new Error('Invalid offline counter');
  if (observed !== undefined && observed <= last) return;
  const next = observed ?? last + 1;
  days[day] = next;
  for (const old of Object.keys(days).sort().slice(0, -2)) delete days[old];
  if (!(day in days)) return;
  localStorage.setItem(key, JSON.stringify(days));
  return 'L' + String(next).padStart(3, '0');
}

const localNumber = (store, order) => {
  try {
    const number = offlineSequence(store, order.day);
    if (number) return number;
  } catch { /* Storage unavailable. Never restart an uncertain sequence at L001. */ }
  // Retain the original fallback when a short number cannot be persisted.
  const id = order.id.startsWith('initial-')
    ? Array.from(crypto.getRandomValues(new Uint8Array(4)), x => x.toString(16).padStart(2, '0')).join('')
    : order.id.slice(0, 8);
  return 'L' + id.toUpperCase();
};
const orderRef = (store, order) => doc(store, 'Orders', order.id);
const warn = error => console.error('Service order sync failed', error.code || error.message);

// Transactions serialize distinct registers. Queue starts locally to preserve tap order.
// Offline tickets have a separate namespace. A late transaction cannot renumber one.
export function issueNumber(store, order, opening) {
  if (issuing.has(order.id)) return issuing.get(order.id);
  const ref = orderRef(store, order);
  const counter = doc(store, 'OrderCounters', order.day);
  const key = counter.path;
  const allocate = () => runTransaction(store.firestore, async tx => {
    const existing = await tx.get(ref);
    if (!existing.exists()) throw new Error('Missing order');
    const assigned = numberOf(existing.data());
    if (assigned) return assigned;
    const last = (await tx.get(counter)).data()?.last || 0;
    const number = last + 1;
    tx.set(counter, { last: number }, { merge: true });
    tx.set(ref, { number }, { merge: true });
    return number;
  });
  let timer;
  let refused = false;
  const ready = opening?.catch(error => {
    refused = true;
    throw error;
  });
  const pending = Promise.all([queues.get(key), ready]).then(allocate);
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Number allocation timed out')), 4500);
  });
  const job = Promise.race([pending, timeout]).catch(() => {
    if (!opening || refused) return null;
    const number = localNumber(store, order);
    // Do not create a phantom order after a rejected opening write, or
    // override a number assigned remotely while this register was disconnected.
    updateDoc(ref, { localNumber: number }).catch(warn);
    return number;
  }).finally(() => {
    clearTimeout(timer);
    issuing.delete(order.id);
    if (queues.get(key) === job) queues.delete(key);
  });
  queues.set(key, job);
  issuing.set(order.id, job);
  return job;
}

// Only opening, moving and closing add a summary write. Quantity edits stay single writes.
export function persistCart(ref, data, previous, write, action = {}) {
  const store = ref.parent.parent;
  const key = ref.id;
  const tableNum = key.slice(store.id.length + 1);
  const empty = data.product === '[]';
  const old = currentOrder(key);
  let order = action.transfer || old;
  let summary;
  let allocate = false;
  if (action.transfer) {
    summary = { ...order, tableNum, state: 'Open' };
  } else if (!empty && !old && (!previous || previous === '[]') && !action.legacy) {
    const seed = storedOrder(key)?.nextId;
    order = newOrder(seed || doc(ref.parent).id, data.date, zones.get(store.id) || 'America/Los_Angeles');
    // Distinguish simultaneous first edits, even if both clocks show the same time.
    order.origin = data.posCartRevision.writer.slice(0, 10);
    if (navigator.onLine === false) order.localNumber = localNumber(store, order);
    else allocate = true;
    summary = { ...order, tableNum, state: 'Open' };
  } else if (empty && old) {
    const sent = localStorage.getItem(key + '-isSent');
    // Keep the identity until the last kitchen cancellation has been emitted.
    if (action.close || !sent || sent === '[]') {
      if (action.close !== 'Moved') {
        // A refresh can keep the local cart while interrupting its first
        // IndexedDB write. A close must be a complete record even then.
        summary = { ...old, tableNum, state: action.close || 'Canceled', closedAt: data.date };
        if (action.mergedInto) summary.mergedInto = action.mergedInto;
      }
      order = null;
    }
  }
  const payload = order ? { ...data, posOrder: order } : { ...data };
  if (!order && empty) payload.nextOrderId = doc(ref.parent).id;
  let result;
  if (summary || action.batch) {
    const batch = action.batch || writeBatch(ref.firestore);
    batch.set(ref, payload);
    if (summary) batch.set(orderRef(store, order || old), summary, { merge: true });
    result = action.committed || batch.commit();
  } else result = write(ref, payload);
  keepOrder(key, order, payload);
  if (allocate) issueNumber(store, order, result);
  return result;
}

export function linkIntent(store, order, intent) {
  if (!order || !intent) return;
  updateDoc(orderRef(store, order), { intents: arrayUnion(intent) }).catch(warn);
}

// A tab can close after the opening batch and before the transaction. Only
// retry from a confirmed server snapshot. The transaction rechecks the number.
export function recoverNumber(snapshot, order = snapshot.data()) {
  if (!order?.day) return;
  // Restore the high-water mark from cached or synced summaries without
  // treating legacy L + eight-character identifiers as sequence numbers.
  if (/^L[0-9]{3,7}$/.test(order.localNumber)) {
    try { offlineSequence(snapshot.ref.parent.parent, order.day, Number(order.localNumber.slice(1))); }
    catch { /* A read-only report must still work without local storage. */ }
  }
  if (!recovery.size && numberOf(order)) return;
  const ref = snapshot.ref;
  if (numberOf(order)) {
    clearTimeout(recovery.get(ref.path));
    recovery.delete(ref.path);
  } else if (!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites &&
             !issuing.has(order.id) && !recovery.has(ref.path)) {
    // Give the originating till time to allocate. Other registers normally
    // see its update and cancel this timer without starting a transaction.
    recovery.set(ref.path, setTimeout(() => {
      recovery.delete(ref.path);
      issueNumber(ref.parent.parent, order);
    }, 5500));
  }
}

export async function printableOrder(store, order) {
  if (!order) return null;
  let number = numberOf(order);
  if (!number && issuing.has(order.id)) number = await issuing.get(order.id);
  if (!number) {
    const ref = orderRef(store, order);
    const cached = await getDocFromCache(ref).catch(() => null);
    number = numberOf(cached?.data());
    if (!number) {
      const snapshot = await getDoc(ref).catch(() => null);
      number = numberOf(snapshot?.data());
      if (!number && snapshot?.exists() && !snapshot.metadata.fromCache) number = await issueNumber(store, order);
    }
  }
  return { ...order, number: number || null };
}
