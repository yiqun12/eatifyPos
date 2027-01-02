import { doc, getDocFromServer, onSnapshot } from 'firebase/firestore';

// Only one register issues numbers offline. Keep the previous day for a 04:59
// opening whose acknowledgement crosses the store's 05:00 rollover.
function sequence(store, day, observed, rejected) {
  const key = 'posOrderNumbers:' + store.path;
  const days = JSON.parse(localStorage.getItem(key) || '{}');
  const last = days[day] ?? 0;
  if (!Number.isSafeInteger(last) || last < 0) throw new Error('Invalid order counter');
  const next = observed ?? last + 1;
  if (!Number.isSafeInteger(next) || next < 0) return;
  if (rejected === undefined ? next <= last : last !== rejected) return;
  days[day] = next;
  for (const old of Object.keys(days).sort().slice(0, -2)) delete days[old];
  if (!(day in days)) return;
  localStorage.setItem(key, JSON.stringify(days));
  return next;
}

export function observeNumber(store, day, number) {
  if (!Number.isSafeInteger(number) || number < 1) return;
  try { sequence(store, day, number); }
  catch { /* A read-only report must still work without local storage. */ }
}

const counterRef = (store, day) => doc(store, 'OrderCounters', day);

// Prime the register even if the cashier is viewing an older reporting period.
export function watchCounter(store, day) {
  return onSnapshot(counterRef(store, day), snap => {
    observeNumber(store, day, snap.data()?.last);
  }, error => console.warn('Order counter unavailable', error.code));
}

// A rejected batch did not consume a number. Only repair that exact
// reservation, never rewind past another opening while the read was pending.
export async function reconcileCounter(store, { day, number }) {
  try {
    const snap = await getDocFromServer(counterRef(store, day));
    if (!snap.metadata.hasPendingWrites) sequence(store, day, snap.data()?.last ?? 0, number);
  } catch { /* Keep the high-water mark until the counter can be verified. */ }
}

export function assignNumber(store, order, batch) {
  const { day } = order;
  let number;
  try { number = sequence(store, day); }
  catch { /* Use a distinct emergency label if we cannot persist the counter. */ }
  if (number) {
    // Write the exact reserved number with the table and order. A replay
    // cannot advance the counter again. Store rules require last + 1.
    batch.set(counterRef(store, day), { last: number }, { merge: true });
    return { number };
  }
  const id = order.id.startsWith('initial-')
    ? Array.from(crypto.getRandomValues(new Uint8Array(4)), x => x.toString(16).padStart(2, '0')).join('')
    : order.id.slice(0, 8);
  return { localNumber: 'L' + id.toUpperCase() };
}
