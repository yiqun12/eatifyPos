import { doc, increment, onSnapshot } from 'firebase/firestore';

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

export function observeNumber(store, day, number) {
  if (!Number.isSafeInteger(number) || number < 1) return;
  try { sequence(store, day, number); }
  catch { /* A read-only report must still work without local storage. */ }
}

export const counterRef = (store, day) => doc(store, 'OrderCounters', day);

// Prime the register even if the cashier is viewing an older reporting period.
export function watchCounter(store, day) {
  return onSnapshot(counterRef(store, day), snap => {
    observeNumber(store, day, snap.data()?.last);
  }, error => console.warn('Order counter unavailable', error.code));
}

export function assignOffline(store, order, batch, candidate) {
  const { day } = order;
  let number = candidate;
  try { number ??= sequence(store, day); }
  catch { /* Use a distinct emergency label if we cannot persist the counter. */ }
  if (number) {
    if (candidate) observeNumber(store, day, candidate);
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
