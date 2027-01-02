import { arrayUnion, doc, runTransaction } from 'firebase/firestore';

export const pendingMessage = 'Check the unresolved card payment before marking this order unpaid.';
export const retryWarning = 'The previous card payment may still succeed. Check the reader before collecting again.';

const markerKey = ref => 'posReader:' + ref.path;
export function rememberPending(ref, id) {
  try { localStorage.setItem(markerKey(ref), id); }
  catch { /* The server reservation still applies. */ }
}

export function pendingHere(ref) {
  try { return localStorage.getItem(markerKey(ref)); }
  catch { return true; }
}

export function cashWarning(store, order) {
  return order?.id && pendingHere(doc(store, 'Orders', order.id)) ? retryWarning : '';
}

export function forgetPending(ticket, id) {
  try {
    if (id && pendingHere(ticket) === id) localStorage.removeItem(markerKey(ticket));
  } catch { /* The server remains authoritative online. */ }
}

function version(data) {
  const revision = data.posCartRevision;
  return revision ? revision.writer + ':' + revision.seq : data.date || '';
}

// Only a successful reservation may dispatch a reader request. A transaction
// retry must never submit an external payment or change browser state.
export async function reserveReader(store, tableNum, order, source, request, replaceId) {
  const ticket = doc(store, 'Orders', order.id);
  const table = doc(store, 'Table', store.id + '-' + tableNum);
  const attempt = await runTransaction(store.firestore, async tx => {
    const current = (await tx.get(ticket)).data();
    // Only supersede the attempt visible when the cashier clicked Retry.
    // Concurrent clicks from the same starting state cannot both dispatch.
    if (current?.pendingCard?.id !== replaceId) {
      throw new Error('Payment changed. Reopen Card Pay to check the latest attempt.');
    }
    const cart = (await tx.get(table)).data();
    if (current?.state !== 'Open' || cart?.posOrder?.id !== order.id || cart.product !== source) {
      throw new Error('Table changed. Reopen the order before collecting.');
    }
    const pendingCard = { ...request, tableNum, version: version(cart) };
    tx.update(ticket, { pendingCard, intents: arrayUnion(request.id) });
    return pendingCard;
  });
  rememberPending(ticket, attempt.id);
  return attempt;
}

export function closeTable(tx, store, table, ticket, order, tableNum, date, nextOrderId, state) {
  tx.set(doc(store, 'TableIsSent', table.id + '-isSent'), { product: '[]', date });
  tx.set(table, { product: '[]', date, nextOrderId });
  tx.set(ticket, { ...order, tableNum, state, closedAt: date, pendingCard: null }, { merge: true });
}

// An old receipt must never release a later attempt, close a new party or
// count a split twice. Keep the reservation for review if the cart changed.
export async function acceptReaderReceipt(store, order, attempt, receipt) {
  const ticket = doc(store, 'Orders', order.id);
  const table = doc(store, 'Table', store.id + '-' + attempt.tableNum);
  const next = doc(table.parent).id;
  const result = await runTransaction(store.firestore, async tx => {
    const current = (await tx.get(ticket)).data();
    const pending = current?.pendingCard;
    if (pending?.id !== attempt.id) return 'handled';
    const payment = (await tx.get(receipt)).data();
    if (payment?.status !== 'succeeded' || payment.id !== attempt.id) return 'pending';
    const cart = (await tx.get(table)).data();
    if (cart?.posOrder?.id !== order.id || current.state !== 'Open' ||
        cart.product === '[]' || pending.tableNum !== attempt.tableNum ||
        !pending.version || version(cart) !== pending.version) return 'review';
    if (pending.partial) {
      tx.update(ticket, { pendingCard: null });
    } else {
      const date = payment.dateTime || new Date().toISOString().slice(0, 22).replace(/[T:.]/g, '-');
      closeTable(tx, store, table, ticket, order, attempt.tableNum, date, next, 'Closed');
    }
    return 'accepted';
  });
  if (result === 'accepted' || result === 'handled') {
    forgetPending(ticket, attempt.id);
  }
  return result;
}
