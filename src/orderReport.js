import { parseDateUTC } from './comonFunctions';

// Payments are scoped to their opening window before grouping. Keep their actual receipt times.
export function orderReport(orders, voids, sessions, status, table, zone) {
  const matches = row => (!status || row.status === status) &&
    (!table || String(row.tableNum ?? '') === table);
  const paidOrders = orders.filter(matches);
  // Incomplete summaries cannot supply an opening time. Prefer the identity
  // on the payment/void, or leave an unlinked legacy row untouched.
  const byId = new Map(sessions.filter(o => o?.id && o.openedAt).map(o => [o.id, o]));
  const intents = new Map();
  const rootOf = ticket => {
    let root = byId.get(ticket.id) || ticket;
    const seen = new Set();
    while (byId.has(root.mergedInto) && !seen.has(root.id)) {
      seen.add(root.id);
      root = byId.get(root.mergedInto);
    }
    return root;
  };
  const groups = new Map();
  const rows = [];
  const group = ticket => {
    const id = ticket.id;
    if (!groups.has(id)) {
      const order = byId.get(id) || ticket;
      groups.set(id, { id, ticket: order, tableNum: order.tableNum,
        date: parseDateUTC(order.openedAt, zone), timestamp: order.openedAt,
        payments: [], voids: [], merged: [] });
    }
    return groups.get(id);
  };
  for (const order of byId.values()) {
    for (const id of order.intents || []) intents.set(id, order);
    if (order.mergedInto && byId.has(order.mergedInto)) {
      group(rootOf(order)).merged.push(order);
    } else if (!status && matches(order)) group(order);
  }
  for (const row of [...paidOrders, ...voids.filter(matches)]) {
    const ticket = row.posOrder || intents.get(row.intent_ID);
    if (!ticket?.openedAt) {
      rows.push(row);
      continue;
    }
    const entry = group(rootOf(ticket));
    if (entry.tableNum == null) entry.tableNum = row.tableNum;
    if (row.status === 'Canceled') entry.voids.push(row);
    else entry.payments.push(row);
  }
  for (const entry of groups.values()) {
    if (!entry.payments.length && !entry.voids.length && (status || !matches(entry))) continue;
    rows.push(entry);
  }
  rows.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  // Preserve the time slots of unnumbered and legacy receipts. Within
  // each business day the opening sequence also resolves clock changes.
  const numbered = new Map();
  rows.forEach((row, index) => {
    const { day, number } = row.ticket || {};
    if (!day || !Number.isSafeInteger(number)) return;
    if (!numbered.has(day)) numbered.set(day, []);
    numbered.get(day).push(index);
  });
  for (const indices of numbered.values()) {
    const ordered = indices.map(i => rows[i]).sort((a, b) => b.ticket.number - a.ticket.number);
    indices.forEach((i, j) => { rows[i] = ordered[j]; });
  }
  return { paidOrders, displayedOrders: rows };
}
