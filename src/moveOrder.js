import { pendingOpeningRemoval } from './cancelTableOpening';
import { queueKitchenChanges } from './kitchenOrder';
import { v4 as uuid } from 'uuid';
import { doc, getDocFromCache, getDocFromServer, runTransaction, writeBatch } from 'firebase/firestore';
import { cartLineKey, groupAndSumItems } from './cartLine';
import { cacheCart, readCart, pendingCartWrite } from './cartRevision';
import { cartWithTimerRules } from './tableTimer';

function rows(raw) {
  const items = JSON.parse(raw);
  if (!Array.isArray(items)) throw new Error('Invalid order');
  return items;
}

// Local batches have no transaction retry. Start each read after the last
// batch was queued locally, without waiting for its network acknowledgement.
let localMoves = Promise.resolve();

// Both carts, both kitchen baselines and any unsent dishes belong to one move.
export async function moveOrder(db, uid, store, from, to, clean, pickerCart) {
  if (!from || !to || from === to) throw new Error('Choose a different desk');
  const shop = doc(db, 'stripe_customers', uid, 'TitleLogoNameContent', store);
  const keys = [store + '-' + from, store + '-' + to];
  const removals = keys.map(pendingOpeningRemoval).filter(Boolean);
  if (removals.length) await Promise.all(removals);
  const initial = keys.map(readCart);
  const refs = [
    ...keys.map(key => doc(shop, 'Table', key)),
    ...keys.map(key => doc(shop, 'TableIsSent', key + '-isSent'))
  ];
  const apply = (tx, snapshots) => {
    const [source, destination, history, destinationHistory] = snapshots.map(snap => snap?.data());
    // Use the current orders, even if the picker opened with older rows.
    // A prior move or checkout may already have emptied the source.
    const moving = rows(cartWithTimerRules(source));
    if (!moving.length) return null;
    // The picker also has a copy of the destination cart. Missing kitchen
    // history leaves its items pending, without re-sending the moved items.
    const target = rows(snapshots[1] ? cartWithTimerRules(destination) : pickerCart ?? readCart(keys[1]));
    const sent = rows(history ? history.product : '[]');
    const targetSent = rows(destinationHistory ? destinationHistory.product :
      snapshots[3] ? '[]' : localStorage.getItem(keys[1] + '-isSent') ?? '[]');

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
    queueKitchenChanges(tx, shop, from, sent, moving, clean, date,
      history?.kitchenRevision || history?.date || 'initial');
    const products = [[], merged, [], printed].map(items => JSON.stringify(items));
    // Both desks get a new baseline, even if the destination had no dishes.
    const kitchenRevision = uuid();
    products.forEach((product, i) => tx.set(refs[i], i < 2
      ? { date, product } : { date, product, kitchenRevision }));
    return { moving, target, products };
  };

  let result;
  const offline = navigator.onLine === false;
  if (offline || keys.some(pendingCartWrite)) {
    // The Firestore cache includes the latest taps before the server does.
    const queued = localMoves.then(async () => {
      const snapshots = await Promise.all(refs.map(async (ref, i) => {
        let cached;
        try { cached = await getDocFromCache(ref); } catch { /* No cached document. */ }
        if (cached?.exists()) return cached;
        if (i === 1 || i === 3) return null;
        if (offline) throw new Error('Incomplete source order');
        return getDocFromServer(ref);
      }));
      const batch = writeBatch(db);
      const change = apply(batch, snapshots);
      if (change) batch.commit().catch(() => window.alert('Desk move failed to sync. Check both orders.'));
      return change;
    });
    localMoves = queued.then(() => {}, () => {});
    result = await queued;
  } else {
    result = await runTransaction(db, async tx => apply(tx, await Promise.all(refs.map(ref => tx.get(ref)))));
  }

  // Table and TableIsSent listeners can arrive seconds apart. Publish the
  // pair before Print and Back is enabled, without undoing a newer order.
  if (!result) return null;
  const { moving, target, products } = result;
  [moving, target].forEach((before, i) => {
    const current = readCart(keys[i]);
    if (current !== initial[i] && current !== JSON.stringify(before) && current !== products[i]) return;
    cacheCart(keys[i], products[i]);
    try {
      localStorage.setItem(keys[i] + '-isSent', products[i + 2]);
    } catch {
      window.alert('Kitchen cache full. Check the order before printing.');
    }
  });
  return { moving, targetWasEmpty: target.length === 0 };
}
