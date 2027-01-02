import { doc, writeBatch } from 'firebase/firestore';
import { writeCart } from './cartRevision';
import { trackKitchenWrite } from './kitchenOrder';

// A checkout is not a kitchen cancellation. Other registers must see both
// empty documents together, including when this device comes back online.
export function clearPaidTable(db, uid, store, table) {
  const key = store + '-' + table;
  const sentKey = key + '-isSent';
  const shop = doc(db, 'stripe_customers', uid, 'TitleLogoNameContent', store);
  const cart = doc(shop, 'Table', key);
  const sent = doc(shop, 'TableIsSent', sentKey);
  const date = new Date().toISOString().slice(0, 22).replace(/[T:.]/g, '-');
  const empty = { product: '[]', date };
  // Keep writeCart's local revision, pending-write handling and rollback.
  const pending = writeCart(key, cart, empty, (ref, data) => {
    const batch = writeBatch(db);
    const { writer, seq } = data.posCartRevision;
    batch.set(ref, data);
    batch.set(sent, { ...empty, kitchenRevision: writer + ':' + seq });
    return batch.commit();
  });
  trackKitchenWrite(sentKey, empty.product, pending);
  return pending;
}
