import { doc, getDocFromCache, writeBatch } from 'firebase/firestore';
import { readCart, writeCart } from './cartRevision';
import { queueKitchenChanges, trackKitchenWrite } from './kitchenOrder';
import { tableRunning } from './tableTimer';

// Serialize only the local read and enqueue step. An offline commit may take hours.
const pending = new Map();
export const pendingOpeningRemoval = key => pending.get(key);

export function cancelTableOpening(db, uid, store, table, item, clean) {
  const key = store + '-' + table;
  const sentKey = key + '-isSent';
  const shop = doc(db, 'stripe_customers', uid, 'TitleLogoNameContent', store);
  const sentRef = doc(shop, 'TableIsSent', sentKey);
  const remove = async () => {
    const cached = await getDocFromCache(sentRef).catch(() => null);
    const history = cached?.exists() ? cached.data() : null;
    const sent = JSON.parse(history?.product ?? localStorage.getItem(sentKey) ?? '[]');
    const cart = JSON.parse(readCart(key));
    const matches = row => row.id === item.id && row.count === item.count;
    const current = cart.find(matches);
    if (!current || !tableRunning(store, current) || current.quantity !== item.quantity) return;

    // Remove only this opening from the sent list. Other edits stay pending.
    const remaining = sent.filter(row => !matches(row));
    const date = new Date().toISOString().slice(0, 22).replace(/[T:.]/g, '-');
    const data = { product: JSON.stringify(cart.filter(row => !matches(row))), date };
    const batch = writeBatch(db);
    const cancel = remaining.length !== sent.length;
    if (cancel) {
      const revision = history?.kitchenRevision || history?.date || 'initial';
      const kitchenRevision = queueKitchenChanges(batch, shop, table, sent, remaining, clean, date, revision);
      batch.set(sentRef, { product: JSON.stringify(remaining), date, kitchenRevision });
    }
    const commit = writeCart(key, doc(shop, 'Table', key), data, (ref, value) => {
      batch.set(ref, value);
      return batch.commit();
    });
    if (cancel) trackKitchenWrite(sentKey, JSON.stringify(remaining), commit);
    else commit.catch(error => console.error('Opening removal failed', error));
  };
  const task = (pending.get(key) || Promise.resolve()).then(remove).finally(() => {
    if (pending.get(key) === task) pending.delete(key);
  });
  pending.set(key, task);
  return task;
}
