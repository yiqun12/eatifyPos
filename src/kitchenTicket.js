import { collection, doc, writeBatch } from 'firebase/firestore';
import { lineTotal } from './cartLine';

function kitchenKey(row) {
  if (row.isTableItem || row.posTimer || row.attributeSelected?.['开台商品']) {
    return JSON.stringify(['timer', row.id, row.count]);
  }
  if (row.id === 'SURCHARGE_ITEM') return 'fee:' + Math.round(lineTotal(row) * 100 / row.quantity);
  const choices = Object.entries(row.attributeSelected || {}).sort().map(([name, values]) => [
    name, [].concat(values).filter(v => v != null && v !== '' && !(name === 'Customized Option' && v === '改价')).sort()
  ]).filter(([, values]) => values.length);
  const id = row.id == null || row.id === '' ? ['legacy', row.count] : String(row.id);
  return JSON.stringify([id, choices, row.tableRemarks || '']);
}

// Recreating an ordinary row changes its ID, but does not change the kitchen order.
export function ticketChanges(sent, current) {
  const changes = new Map();
  for (const [rows, sign] of [[sent, -1], [current, 1]]) {
    for (const row of rows) {
      const key = kitchenKey(row);
      const change = changes.get(key) || { quantity: 0 };
      change.quantity += sign * Number(row.quantity);
      if (sign > 0) change.current = row;
      else change.sent = row;
      changes.set(key, change);
    }
  }
  const added = [], removed = [];
  for (const change of changes.values()) {
    if (!change.quantity) continue;
    const row = change.quantity > 0 ? change.current : change.sent;
    const quantity = Math.abs(change.quantity);
    (change.quantity > 0 ? added : removed).push({
      ...row, quantity, itemTotalPrice: lineTotal(row) / row.quantity * quantity
    });
  }
  return [['SendToKitchen', added], ['DeletedSendToKitchen', removed]].filter(([, rows]) => rows.length);
}

export function queueTicket(db, uid, store, table, cart, clean, cancelled) {
  const key = store + '-' + table + '-isSent';
  const previous = localStorage.getItem(key);
  let sent;
  try { sent = JSON.parse(previous ?? '[]'); }
  catch { /* Never interpret a corrupt ticket as an empty table. */ }
  if (!Array.isArray(sent)) {
    window.alert('Kitchen history is invalid. Check this table before sending again.');
    return;
  }
  // Removing an open timer must not send unrelated pending food.
  const current = cancelled
    ? sent.filter(row => row.id !== cancelled.id || row.count !== cancelled.count)
    : cart;
  const product = JSON.stringify(current);
  if (product === previous || (!previous && !current.length)) return;
  const shop = doc(db, 'stripe_customers', uid, 'TitleLogoNameContent', store);
  const date = new Date().toISOString().slice(0, 22).replace(/[T:.]/g, '-');
  const batch = writeBatch(db);
  for (const [type, rows] of ticketChanges(sent, current)) {
    batch.set(doc(collection(shop, type)), { date, data: clean(rows), selectedTable: table });
  }
  batch.set(doc(shop, 'TableIsSent', key), { product, date });
  const pending = batch.commit();
  pending.catch(error => {
    console.error('Kitchen sync failed', error);
    if (localStorage.getItem(key) === product) {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
    window.alert('Kitchen sync failed. Check the ticket before printing again.');
  });
  // A queued ticket must not interrupt the corresponding cart removal.
  try { localStorage.setItem(key, product); }
  catch { window.alert('Kitchen cache full. Check the ticket before printing again.'); }
}
