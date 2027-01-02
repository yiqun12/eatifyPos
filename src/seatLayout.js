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

// One coordinator per mounted shop. Both initial load and Discard can finish
// after a newer read or save. Only the newest request may publish a layout.
export function createSeatLayoutSync(store) {
  const key = store + '_restaurant_seat_arrangement';
  let revision = 0;
  let fallback;
  let saving = false;

  function publish(layout) {
    try {
      localStorage.setItem(key, layout);
      fallback = undefined;
      return true;
    } catch {
      fallback = { type: 'seatLayoutFallback', store: key, layout };
      return false;
    }
  }

  return {
    message: () => fallback ?? key,
    invalidate() { revision++; },
    async refresh(read) {
      if (saving) return;
      const request = ++revision;
      const snapshot = await read();
      if (request !== revision || !snapshot.exists()) return;
      // A cached Firestore document can predate a confirmed transaction.
      if (snapshot.metadata?.fromCache && (fallback || localStorage.getItem(key) !== null)) return;
      const data = snapshot.data();
      publish(data.restaurant_seat_arrangement ?? 'null');
      return data;
    },
    async save(layout, commit) {
      if (saving) throw new SeatLayoutError('A layout save is already in progress.');
      revision++;
      saving = true;
      try {
        await commit();
        return publish(layout);
      } finally {
        saving = false;
      }
    }
  };
}
