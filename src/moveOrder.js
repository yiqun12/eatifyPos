import { queueKitchenChanges } from './kitchenOrder';
import { v4 as uuid } from 'uuid';
import { doc, getDocFromCache, runTransaction, writeBatch } from 'firebase/firestore';
import { cartLineKey, groupAndSumItems } from './cartLine';
import { cacheCart, readCart, pendingCartWrite } from './cartRevision';
import { cartWithTimerRules } from './tableTimer';

function rows(snapshot, kitchen) {
  if (kitchen && !snapshot.exists() && !snapshot.metadata.fromCache) return [];
  const data = snapshot.data();
  const items = JSON.parse(kitchen ? data?.product : cartWithTimerRules(data));
  if (!Array.isArray(items)) throw new Error('Invalid order');
  return items;
}

// Both carts, both kitchen baselines and any unsent dishes belong to one move.
export async function moveOrder(db, uid, store, from, to, empty, displayed, clean) {
  if (!from || !to || from === to) throw new Error('Choose a different desk');
  const shop = doc(db, 'stripe_customers', uid, 'TitleLogoNameContent', store);
  const keys = [store + '-' + from, store + '-' + to];
  const refs = [
    ...keys.map(key => doc(shop, 'Table', key)),
    ...keys.map(key => doc(shop, 'TableIsSent', key + '-isSent'))
  ];
  const apply = (tx, snapshots) => {
    const [moving, target, sent, targetSent] = snapshots.map((snap, i) => rows(snap, i >= 2));
    if (!moving.length || JSON.stringify(moving) !== displayed ||
        readCart(keys[0]) !== displayed || (target.length === 0) !== empty ||
        readCart(keys[1]) !== JSON.stringify(target)) {
      throw new Error('Order changed while choosing a desk');
    }

    const merged = groupAndSumItems([...moving, ...target]);
    const printed = groupAndSumItems([...moving, ...targetSent]);
    // If the destination already had an unsent portion of the same dish,
    // its retained row ID must also identify the printed portion.
    const counts = new Map(merged.map(item => [cartLineKey(item), item.count]));
    for (const item of printed) {
      const key = cartLineKey(item);
      if (counts.has(key)) item.count = counts.get(key);
    }
    const date = new Date().toISOString().slice(0, 22).replace(/[T:.]/g, '-');
    const previous = snapshots[2].data();
    queueKitchenChanges(tx, shop, from, sent, moving, clean, date,
      previous?.kitchenRevision || previous?.date || 'initial');
    const products = [[], merged, [], printed].map(items => JSON.stringify(items));
    // Both desks get a new baseline, even if the destination had no dishes.
    const kitchenRevision = uuid();
    products.forEach((product, i) => tx.set(refs[i], i < 2
      ? { date, product } : { date, product, kitchenRevision }));
    return { moving, target, products };
  };

  let result;
  if (navigator.onLine === false) {
    // A cache miss is not proof that a desk has never sent an order.
    const snapshots = await Promise.all(refs.map(ref => getDocFromCache(ref)));
    if (snapshots.some(snap => !snap.exists())) throw new Error('Incomplete offline order');
    const batch = writeBatch(db);
    result = apply(batch, snapshots);
    // Local snapshot listeners publish the batch immediately. The server
    // acknowledgement can arrive hours later, after the device reconnects.
    batch.commit().catch(() => window.alert('Desk move failed to sync. Check both orders.'));
  } else {
    // Only wait for these desks. A lost connection must not leave the picker locked.
    const pending = keys.map(pendingCartWrite).filter(Boolean);
    if (pending.length) {
      let timer;
      try {
        await Promise.race([Promise.all(pending), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Desk sync timed out')), 2500);
        })]);
      } finally {
        clearTimeout(timer);
      }
    }
    result = await runTransaction(db, async tx => apply(tx, await Promise.all(refs.map(ref => tx.get(ref)))));
  }

  // Table and TableIsSent listeners can arrive seconds apart. Publish the
  // pair before Print and Back is enabled, without undoing a newer order.
  const { moving, target, products } = result;
  [moving, target].forEach((before, i) => {
    const current = readCart(keys[i]);
    if (current !== JSON.stringify(before) && current !== products[i]) return;
    cacheCart(keys[i], products[i]);
    try {
      localStorage.setItem(keys[i] + '-isSent', products[i + 2]);
    } catch {
      window.alert('Kitchen cache full. Check the order before printing.');
    }
  });
  return moving;
}
