import { onSnapshot, onSnapshotsInSync, query, where } from 'firebase/firestore';

// A receipt can be in both ranges. Keep distinct split payments even if
// their order number, timestamp and amount are identical.
export function openingPayments(receipts, sessions, from, until) {
  const tickets = new Map();
  for (const order of sessions) {
    if (order.openedAt) for (const id of order.intents || []) tickets.set(id, order);
  }
  const rows = [];
  for (const [id, payment] of receipts) {
    const posOrder = payment.posOrder?.openedAt ? payment.posOrder : tickets.get(payment.id);
    const revenueAt = posOrder?.openedAt || payment.dateTime;
    if (payment.dateTime && revenueAt >= from && revenueAt < until) {
      rows.push({ ...payment, posOrder, revenueAt, intent_ID: payment.id, id });
    }
  }
  return reconcileFullPayments(rows, sessions);
}

// A full card attempt can succeed after the operator has closed the same
// order another way. Keep its receipt visible for reconciliation, without
// treating it as a split. Never infer this from a table, date or price alone.
function reconcileFullPayments(rows, sessions) {
  const attempted = new Map();
  for (const ticket of sessions) {
    for (const id of ticket.fullCardIntents || []) attempted.set(id, ticket.id);
  }
  if (!attempted.size) return rows;
  const groups = new Map();
  for (const row of rows) {
    const id = row.posOrder?.id;
    if (!id || row.status !== 'succeeded') continue;
    const card = row.powerBy === 'POS Machine' && attempted.get(row.intent_ID) === id;
    const closing = row.fullCheckout && ['Paid by Cash', 'Unpaid'].includes(row.powerBy);
    if (!card && !closing) continue;
    if (!groups.has(id)) groups.set(id, { cards: [], closing: [] });
    groups.get(id)[card ? 'cards' : 'closing'].push(row);
  }
  const extra = new Set();
  for (const { cards, closing } of groups.values()) {
    if (!cards.length || closing.length > 1) continue;
    cards.sort((a, b) => a.dateTime.localeCompare(b.dateTime) || a.id.localeCompare(b.id));
    const sale = closing[0] || cards.shift();
    const cents = row => Math.round(Number(row.metadata?.total) * 100);
    for (const card of cards) {
      if (!(cents(sale) > 0) || cents(card) !== cents(sale)) continue;
      if (card.currency && sale.currency && card.currency !== sale.currency) continue;
      (sale.additionalCards ??= []).push(card);
      extra.add(card);
    }
  }
  return rows.filter(row => !extra.has(row));
}

// Keep the original payment timestamp for receipts. Firestore 9 cannot OR
// two ranges on different fields, so join the results by document ID.
export function watchOpeningRevenue(payments, orders, from, until, receive, fail) {
  const sources = new Map();
  let active = true;
  let dirty = false;
  function watch(key, source) {
    const entry = {};
    sources.set(key, entry);
    entry.stop = onSnapshot(source, { includeMetadataChanges: true }, snap => {
      if (sources.get(key) !== entry) return;
      entry.snap = snap;
      dirty = true;
    }, error => {
      if (active && sources.get(key) === entry) {
        stop();
        fail(error);
      }
    });
  }
  const range = (ref, field) => query(ref, where(field, '>=', from), where(field, '<', until));
  watch('opened', range(orders, 'openedAt'));
  watch('paid', range(payments, 'dateTime'));
  watch('linked', range(payments, 'posOrder.openedAt'));

  // A card receipt may arrive after the payment dialog has closed, before
  // posOrder was attached. Resolve only unmatched intents in either direction.
  const sync = onSnapshotsInSync(payments.firestore, () => {
    if (!active || !dirty) return;
    dirty = false;
    const opened = sources.get('opened').snap;
    const paid = sources.get('paid').snap;
    const linked = sources.get('linked').snap;
    if (!opened || !paid || !linked) return;
    const sessions = opened.docs.map(d => d.data());
    const receipts = new Map();
    function addPayments(snapshot) {
      for (const doc of snapshot.docs) {
        if (!receipts.has(doc.id)) receipts.set(doc.id, doc.data());
      }
    }
    addPayments(linked);
    addPayments(paid);
    const known = new Set(sessions.flatMap(o => o.intents || []).filter(Boolean));
    const seen = new Set();
    const missing = new Set();
    for (const p of receipts.values()) {
      if (!p.id || p.id === 'pi_none') continue;
      seen.add(p.id);
      if (!p.posOrder?.openedAt && !known.has(p.id)) missing.add(p.id);
    }
    const needed = new Set(['opened', 'paid', 'linked']);
    function batches(ref, field, op, ids) {
      for (let i = 0; i < ids.length; i += 10) {
        const batch = ids.slice(i, i + 10);
        const key = field + JSON.stringify(batch);
        needed.add(key);
        if (!sources.has(key)) watch(key, query(ref, where(field, op, batch)));
      }
    }
    batches(orders, 'intents', 'array-contains-any', [...missing]);
    batches(payments, 'id', 'in', [...known].filter(id => !seen.has(id)));
    for (const [key, entry] of sources) {
      if (!needed.has(key)) {
        sources.delete(key);
        entry.stop();
      }
    }
    // Publish only complete sets. Month reports also require every query
    // to have reached the server before showing totals.
    let fromCache = false;
    for (const [key, { snap }] of sources) {
      if (!snap) return;
      if (snap.metadata.fromCache) fromCache = true;
      if (key.startsWith('intents')) sessions.push(...snap.docs.map(d => d.data()));
      if (key.startsWith('id')) addPayments(snap);
    }
    receive(openingPayments(receipts, sessions, from, until), opened.docs, fromCache);
  });
  function stop() {
    active = false;
    sync();
    for (const entry of sources.values()) entry.stop();
    sources.clear();
  }
  return stop;
}
