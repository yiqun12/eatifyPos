// Table is mutable. A service order survives a move, partial payments and the 05:00 boundary.
import { arrayUnion, doc, getDoc, getDocFromCache, increment, onSnapshot, runTransaction, updateDoc, writeBatch } from 'firebase/firestore';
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

// One register while disconnected. Keep the previous day for a 04:59
// opening whose acknowledgement crosses the store's 05:00 rollover.
function sequence(store, day, observed) {
  const key = 'posOrderNumbers:' + store.path;
  const days = JSON.parse(localStorage.getItem(key) || '{}');
  const last = days[day] ?? 0;
  if (!Number.isSafeInteger(last) || last < 0) throw new Error('Invalid order counter');
  const next = observed ?? last + 1;
  if (!Number.isSafeInteger(next) || next <= last) return;
  days[day] = next;
  for (const old of Object.keys(days).sort().slice(0, -2)) delete days[old];
  if (!(day in days)) return;
  localStorage.setItem(key, JSON.stringify(days));
  return next;
}

function observe(store, day, number) {
  if (!Number.isSafeInteger(number) || number < 1) return;
  try { sequence(store, day, number); }
  catch { /* A read-only report must still work without local storage. */ }
}

const counterRef = (store, day) => doc(store, 'OrderCounters', day);

// Prime the register even if the cashier is viewing an older reporting period.
export function watchCounter(store, day) {
  return onSnapshot(counterRef(store, day), snap => {
    observe(store, day, snap.data()?.last);
  }, warn);
}

function assignOffline(store, order, batch, candidate) {
  const { day } = order;
  let number = candidate;
  try { number ??= sequence(store, day); }
  catch { /* Use a distinct emergency label if we cannot persist the counter. */ }
  if (number) {
    if (candidate) observe(store, day, candidate);
    // A submitted transaction may have committed just before losing its reply.
    // In that case replay its exact value, never a second increment.
    batch.set(counterRef(store, day), { last: candidate ?? increment(1) }, { merge: true });
    return { number };
  }
  const id = order.id.startsWith('initial-')
    ? Array.from(crypto.getRandomValues(new Uint8Array(4)), x => x.toString(16).padStart(2, '0')).join('')
    : order.id.slice(0, 8);
  return { localNumber: 'L' + id.toUpperCase() };
}

const orderRef = (store, order) => doc(store, 'Orders', order.id);
const warn = error => console.error('Service order sync failed', error.code || error.message);

// An opening can still be waiting for the network when the next table
// opens offline. Finish earlier reservations first, in tap order.
const waiting = new Map();
function drain(key) {
  for (const reserve of waiting.get(key) || []) reserve();
}

export function issueNumber(store, order, opening) {
  if (issuing.has(order.id)) return issuing.get(order.id);
  const ref = orderRef(store, order);
  const counter = counterRef(store, order.day);
  const key = counter.path;
  let candidate;
  let finished = false;
  const allocate = () => {
    if (finished) return;
    return runTransaction(store.firestore, async tx => {
      const existing = await tx.get(ref);
      if (!existing.exists()) throw new Error('Missing order');
      const assigned = numberOf(existing.data());
      if (assigned) return assigned;
      const last = (await tx.get(counter)).data()?.last || 0;
      if (finished) return;
      candidate = last + 1;
      tx.set(counter, { last: candidate }, { merge: true });
      tx.set(ref, { number: candidate }, { merge: true });
      return candidate;
    });
  };
  let timer, reserve;
  const offline = new Promise(resolve => {
    reserve = () => {
      if (finished || !opening) return;
      finished = true;
      const batch = writeBatch(store.firestore);
      const fields = assignOffline(store, order, batch, candidate);
      // Never create a phantom order if the original opening was rejected.
      batch.update(ref, fields);
      batch.commit().catch(warn);
      resolve(numberOf(fields));
    };
    if (opening) {
      if (!waiting.has(key)) waiting.set(key, new Set());
      waiting.get(key).add(reserve);
    }
    timer = setTimeout(() => opening ? drain(key) : resolve(null), 4500);
  });
  const pending = Promise.all([queues.get(key), opening]).then(allocate, () => null);
  const job = Promise.race([pending, offline]).catch(error => {
    if (!opening || error.code === 'permission-denied') {
      warn(error);
      return null;
    }
    drain(key);
    return offline;
  }).then(number => {
    observe(store, order.day, number);
    return number;
  }).finally(() => {
    finished = true;
    clearTimeout(timer);
    const set = waiting.get(key);
    set?.delete(reserve);
    if (!set?.size) waiting.delete(key);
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
  let batch = action.batch;
  if (action.transfer) {
    summary = { ...order, tableNum, state: 'Open' };
  } else if (!empty && !old && (!previous || previous === '[]') && !action.legacy) {
    const seed = storedOrder(key)?.nextId;
    order = newOrder(seed || doc(ref.parent).id, data.date, zones.get(store.id) || 'America/Los_Angeles');
    // Distinguish simultaneous first edits, even if both clocks show the same time.
    order.origin = data.posCartRevision.writer.slice(0, 10);
    if (navigator.onLine === false) {
      drain(counterRef(store, order.day).path);
      batch ??= writeBatch(ref.firestore);
      Object.assign(order, assignOffline(store, order, batch));
    } else allocate = true;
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
    batch ??= writeBatch(ref.firestore);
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
  // Historical L-prefixed receipts retain their original labels.
  if (order.number) observe(snapshot.ref.parent.parent, order.day, order.number);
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
