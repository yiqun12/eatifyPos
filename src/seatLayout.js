import { doc, runTransaction } from 'firebase/firestore';
import { readCart } from './cartRevision';

export class SeatLayoutError extends Error {}

function emptyCart(value) {
  try {
    const rows = JSON.parse(value);
    return Array.isArray(rows) && rows.length === 0;
  } catch {
    return false;
  }
}

// Read the layout and every affected cart before any writes. Firestore retries
// the entire transaction if another register changes a cart during the save.
export function saveSeatLayout(db, uid, store, base, layout) {
  const shop = doc(db, 'stripe_customers', uid, 'TitleLogoNameContent', store);
  const names = data => new Set(JSON.parse(data).table.map(row => row.tableName));
  const before = base == null || base === 'null' ? new Set() : names(base);
  const after = names(layout);
  const changed = [...new Set([...before, ...after])].filter(name => before.has(name) !== after.has(name));

  return runTransaction(db, async tx => {
    const snapshot = await tx.get(shop);
    if ((snapshot.data()?.restaurant_seat_arrangement ?? 'null') !== (base ?? 'null')) {
      throw new SeatLayoutError('The layout changed on another device. Discard changes and reopen the layout.');
    }
    const carts = await Promise.all(changed.map(name => tx.get(doc(shop, 'Table', store + '-' + name))));
    carts.forEach((cart, index) => {
      const name = changed[index];
      const local = readCart(store + '-' + name);
      if ((local != null && !emptyCart(local)) || (cart.exists() && !emptyCart(cart.data().product))) {
        throw new SeatLayoutError(`Check table ${name} before saving. Its cart is not empty or could not be verified.`);
      }
      if (before.has(name)) {
        if (cart.exists()) tx.delete(cart.ref);
      } else if (!cart.exists()) {
        // Each new table needs its own opening ID, even when a name is reused.
        tx.set(cart.ref, { product: '[]', nextOrderId: doc(cart.ref.parent).id });
      }
    });
    tx.update(shop, { restaurant_seat_arrangement: layout });
  });
}
