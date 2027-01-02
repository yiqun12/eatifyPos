import { collection, doc, writeBatch } from 'firebase/firestore';
import { lineTotal } from './cartLine';

export function kitchenChanges(sent, cart) {
  const before = new Map(sent.map(row => [String(row.count), row]));
  const after = new Map(cart.map(row => [String(row.count), row]));
  const added = [];
  const removed = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(key);
    const next = after.get(key);
    const change = Number(next?.quantity ?? 0) - Number(old?.quantity ?? 0);
    if (!change) continue;
    const row = change > 0 ? next : old;
    const quantity = Math.abs(change);
    const rows = change > 0 ? added : removed;
    rows.push({ ...row, quantity, itemTotalPrice: lineTotal(row) / row.quantity * quantity });
  }
  return [['SendToKitchen', added], ['DeletedSendToKitchen', removed]]
    .filter(([, items]) => items.length);
}

// Update the local baseline before a second tap can read it. The job and
// baseline must succeed or fail together, including queued offline writes.
export function sendKitchenOrder(db, uid, store, selectedTable, cart, clean, history) {
  const key = store + '-' + selectedTable + '-isSent';
  const previous = history === undefined ? localStorage.getItem(key) : history;
  const sent = JSON.parse(previous);
  if (!Array.isArray(sent)) throw new Error('Kitchen history not verified');
  const product = JSON.stringify(cart);
  if (previous === product) {
    if (localStorage.getItem(key) !== previous) localStorage.setItem(key, previous);
    return;
  }
  const shop = doc(db, 'stripe_customers', uid, 'TitleLogoNameContent', store);
  const batch = writeBatch(db);
  const date = new Date().toISOString().slice(0, 22).replace(/[T:.]/g, '-');
  for (const [name, rows] of kitchenChanges(sent, cart)) {
    batch.set(doc(collection(shop, name)), { date, data: clean(rows), selectedTable });
  }
  batch.set(doc(shop, 'TableIsSent', key), { product, date });
  trackKitchenWrite(key, product, batch.commit());
}

export function trackKitchenWrite(key, product, pending) {
  const previous = localStorage.getItem(key);
  try {
    localStorage.setItem(key, product);
  } catch {
    window.alert('Kitchen cache full. Check the ticket before printing again.');
  }
  pending.catch(error => {
    console.error('Kitchen sync failed', error);
    window.alert('Kitchen sync failed. Check the ticket before printing again.');
    if (localStorage.getItem(key) === product) {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });
}
