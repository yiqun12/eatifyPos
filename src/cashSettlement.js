import { collection, doc, getDocFromCache } from 'firebase/firestore';
import { commitCarts, readCart } from './cartRevision';
import { keepOrder } from './serviceOrders';

// A refresh can interrupt the few milliseconds between pressing Collect and
// IndexedDB accepting the write. Keep this tab's cash-only batch until then.
// Reuse the same payment document on recovery. Never replay a card request.
const prefix = store => 'posCheckout:' + store.path + '/';

function submit(store, ref, payment, close, marker) {
  const key = store.id + '-' + payment.tableNum;
  const pending = commitCarts(store, payment.dateTime, [
    { key, product: '[]', sent: '[]', action: { close } }
  ], batch => batch.set(ref, payment));
  const clear = () => { if (marker) sessionStorage.removeItem(marker); };
  pending.then(clear, error => {
    clear();
    console.error('Checkout failed', error);
  });
  // Reading our own local write is enough. Waiting for the server blocks offline use.
  if (marker) getDocFromCache(ref).then(snap => { if (snap.exists()) clear(); }).catch(() => {});
}

export function settleCash(store, payment, close) {
  const ref = doc(collection(store, 'success_payment'));
  let marker;
  if (payment.posOrder && navigator.onLine === false) {
    try {
      const name = prefix(store) + ref.id;
      const product = readCart(store.id + '-' + payment.tableNum);
      sessionStorage.setItem(name, JSON.stringify({ product, payment, close, savedAt: Date.now() }));
      marker = name;
    } catch {
      window.alert('Storage unavailable. Do not refresh before checkout finishes syncing.');
    }
  }
  submit(store, ref, payment, close, marker);
}

export async function resumeCash(store) {
  const start = prefix(store);
  for (const name of Object.keys(sessionStorage).filter(key => key.startsWith(start))) {
    try {
      const { product, payment, close, savedAt } = JSON.parse(sessionStorage.getItem(name));
      const ref = doc(store, 'success_payment', name.slice(start.length));
      const key = store.id + '-' + payment.tableNum;
      const table = (await getDocFromCache(doc(store, 'Table', key))).data();
      const saved = await getDocFromCache(ref).catch(() => null);
      if (saved?.exists()) {
        sessionStorage.removeItem(name);
      } else if (table?.posOrder?.id && table.posOrder.id === payment.posOrder.id &&
                 table.product === product && payment.uid === store.parent.parent.id &&
                 payment.store === store.id && Math.abs(Date.now() - savedAt) < 300000 &&
                 ((close === 'Closed' && payment.powerBy === 'Paid by Cash') ||
                  (close === 'Unpaid' && payment.powerBy === 'Unpaid'))) {
        keepOrder(key, table.posOrder);
        submit(store, ref, payment, close, name);
      } else throw new Error('Changed table');
    } catch {
      window.alert('Interrupted cash checkout. Check Daily Revenue and the table before collecting again.');
    }
  }
}
