// Table is mutable. A service order survives a move, partial payments and the 05:00 boundary.
import { arrayUnion, doc, setDoc, getDoc, getDocFromCache, updateDoc, writeBatch } from 'firebase/firestore';
import moment from 'moment-timezone';
import { revenueDayKey } from './revenueDates';
import { assignNumber, observeNumber } from './orderCounter';
import { commitOpening, stageOpening, trackOpening } from './openingRecovery';

const zones = new Map();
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

// A reconnect can replay an already committed kitchen message. Use the
// same generated ID for that write without a create-only precondition.
export async function writeKitchenEvent(events, data) {
  const ref = doc(events);
  await setDoc(ref, data, { merge: true });
  return ref;
}

// Table and TableIsSent have independent listeners. An old kitchen snapshot
// can arrive after checkout or after a new party has already taken the table.
export function readKitchen(key) {
  const owner = localStorage.getItem(key + '-isSent-order');
  if (owner && owner !== currentOrder(key)?.id) return '[]';
  return localStorage.getItem(key + '-isSent') || '[]';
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

const orderRef = (store, order) => doc(store, 'Orders', order.id);
const warn = error => console.error('Service order sync failed', error.code || error.message);

// Only opening, moving and closing add a summary write. Quantity edits stay single writes.
export function persistCart(ref, data, previous, write, action = {}) {
  const store = ref.parent.parent;
  const key = ref.id;
  const tableNum = key.slice(store.id.length + 1);
  const empty = data.product === '[]';
  const old = currentOrder(key);
  let order = action.transfer || old;
  let summary;
  let opening;
  let batch = action.batch;
  if (action.transfer) {
    summary = { ...order, tableNum, state: 'Open' };
  } else if (!empty && !old && (!previous || previous === '[]') && !action.legacy) {
    const seed = storedOrder(key)?.nextId;
    order = newOrder(seed || doc(ref.parent).id, data.date, zones.get(store.id) || 'America/Los_Angeles');
    // Distinguish simultaneous first edits, even if both clocks show the same time.
    order.origin = data.posCartRevision.writer.slice(0, 10);
    batch ??= writeBatch(ref.firestore);
    Object.assign(order, assignNumber(store, order, batch));
    opening = order;
    summary = { ...order, tableNum, state: 'Open' };
  } else if (empty && old) {
    const sent = readKitchen(key);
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
    const marker = opening?.number && !action.batch ? stageOpening(store, key, payload) : null;
    result = action.committed || (opening ? commitOpening(batch, ref, payload) : batch.commit());
    if (opening?.number) trackOpening(store, opening, result, marker);
  } else result = write(ref, payload);
  keepOrder(key, order, payload);
  return result;
}

export function linkIntent(store, order, intent, full = false) {
  if (!order || !intent) return;
  updateDoc(orderRef(store, order), {
    intents: arrayUnion(intent),
    ...(full && { fullCardIntents: arrayUnion(intent) })
  }).catch(warn);
}

// Seed the register from cached summaries without renumbering old tickets.
export function recoverNumber(snapshot, order = snapshot.data()) {
  if (order?.day && order.number) observeNumber(snapshot.ref.parent.parent, order.day, order.number);
}

export async function printableOrder(store, order) {
  if (!order) return null;
  let number = numberOf(order);
  // Older carts may only have the number in their order summary.
  if (!number) {
    const ref = orderRef(store, order);
    const cached = await getDocFromCache(ref).catch(() => null);
    number = numberOf(cached?.data());
    if (!number) {
      const snapshot = await getDoc(ref).catch(() => null);
      number = numberOf(snapshot?.data());
    }
  }
  return { ...order, number: number || null };
}
