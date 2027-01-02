import { collection, doc, writeBatch } from 'firebase/firestore';
import { lineTotal } from './cartLine';

// Re-adding a dish creates a fresh row UUID. Only timed sessions need that
// identity. Compare regular dishes by what the kitchen actually prepares.
function kitchenKey(row) {
  if (row.isTableItem || row.posTimer || row.attributeSelected?.['开台商品']) {
    return JSON.stringify(['timer', row.id, row.count]);
  }
  const selected = row.attributeSelected || {};
  const options = [];
  for (const name of Object.keys(selected).sort()) {
    // The editor also stores its default price adjustment as a custom option.
    const values = [].concat(selected[name]).filter(value =>
      value != null && value !== '' && !(name === 'Customized Option' && value === '改价'));
    if (values.length) options.push([name, values.sort()]);
  }
  const id = row.id == null || row.id === '' ? ['legacy', row.count] : String(row.id);
  return JSON.stringify([id, options, row.tableRemarks || '']);
}

function kitchenLines(rows) {
  const lines = new Map();
  for (const row of rows) {
    const key = kitchenKey(row);
    const quantity = Number(row.quantity);
    if (!Number.isFinite(quantity) || quantity < 0) throw new Error('Invalid kitchen quantity');
    if (!quantity) continue;
    const line = lines.get(key);
    if (line) line.quantity += quantity;
    else lines.set(key, { row, quantity });
  }
  return lines;
}

export function kitchenChanges(sent, cart) {
  const before = kitchenLines(sent);
  const after = kitchenLines(cart);
  const added = [];
  const removed = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(key);
    const next = after.get(key);
    const change = (next?.quantity ?? 0) - (old?.quantity ?? 0);
    if (!change) continue;
    const row = change > 0 ? next.row : old.row;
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
