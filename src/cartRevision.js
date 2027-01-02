import { cartWithTimerRules } from './tableTimer';
import { doc, getDocFromCache, writeBatch } from "firebase/firestore";
import { currentOrder, persistCart, keepOrder, storedOrder } from "./serviceOrders";

// Revisions are comparable only within this page, never across devices.
const writer = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
const latest = new Map();
const volatile = new Map();
let seq = 0;
let warned = false;

export function readCart(key) {
  // A second tab can replay an older snapshot into shared storage between taps.
  // Yield to another editor as soon as our pending revision is no longer current.
  const state = latest.get(key);
  if (state?.product !== undefined &&
      localStorage.getItem(pendingKey(key)) === token({ writer, seq: state.seq })) {
    return state.product;
  }
  return volatile.get(key) ?? localStorage.getItem(key);
}

export function cacheCart(key, product) {
  const state = latest.get(key);
  if (state?.product !== undefined) state.product = product;
  try {
    localStorage.setItem(key, product);
    volatile.delete(key);
  } catch (error) {
    volatile.set(key, product);
    if (!warned) {
      warned = true;
      window.alert("Local storage full. Check the order and sync before closing this page.");
    }
  }
}

// Pending Firestore writes can be echoed in *every* tab. Share just the
// revision so a report tab can recognize an older echo from the same writer.
const pendingKey = key => "posCartPending:" + key;
const token = revision => revision.writer + ":" + revision.seq;

function behindPendingWrite(key, revision) {
  try {
    const head = localStorage.getItem(pendingKey(key));
    const prefix = revision.writer + ":";
    return head?.startsWith(prefix) && Number(head.slice(prefix.length)) > revision.seq;
  } catch {
    return false; // Storage unavailable. The editing page still has its own value.
  }
}

function clearPending(key, revision) {
  try {
    const name = pendingKey(key);
    if (localStorage.getItem(name) === token(revision)) localStorage.removeItem(name);
  } catch { /* This optional hint must never prevent order recovery. */ }
}

export function forgetCart(key) {
  keepOrder(key, null);
  latest.delete(key);
  volatile.delete(key);
}

export function applyCartSnapshot(key, data, hasPendingWrites = false) {
  const state = latest.get(key);
  const revision = data.posCartRevision;
  if (hasPendingWrites && revision && revision.writer !== writer &&
      behindPendingWrite(key, revision)) return false;
  if (state) {
    if (revision?.writer === writer) {
      if (revision.seq !== state.seq || state.rejected || state.superseded) return false;
      state.waiting = false;
    } else {
      if (state.waiting) return false;
      state.superseded = true;
      state.product = undefined;
    }
  }
  const previous = currentOrder(key);
  const concurrentOpen = !hasPendingWrites && previous?.origin === writer.slice(0, 10) &&
    previous.id === data.posOrder?.id && previous.origin !== data.posOrder.origin &&
    readCart(key) !== data.product;
  keepOrder(key, data.posOrder, data);
  cacheCart(key, data.product);
  if (concurrentOpen) window.alert("Two registers opened this table together. Check the items before sending or charging.");
  return true;
}

export function writeCart(key, ref, data, setDoc, action) {
  const previous = latest.get(key);
  const priorProduct = readCart(key);
  const revision = { writer, seq: ++seq };
  const state = {
    seq, waiting: true, product: data.product,
    priorOrder: previous?.waiting ? previous.priorOrder : storedOrder(key),
    fallback: previous?.fallback ?? priorProduct ?? "[]"
  };
  latest.set(key, state);
  let pending;
  try {
    const payload = { ...data, posCartRevision: revision };
    pending = ref?.parent?.id === 'Table'
      ? persistCart(ref, payload, priorProduct, setDoc, action)
      : setDoc(ref, payload);
  } catch (error) {
    if (previous) latest.set(key, previous);
    else latest.delete(key);
    window.alert("Order write failed. Check the table before continuing.");
    throw error;
  }
  // Older offline writes can wait for hours. Only the newest needs the cart.
  if (previous) previous.product = undefined;
  cacheCart(key, data.product);
  try {
    localStorage.setItem(pendingKey(key), token(revision));
  } catch { /* Keep the cart usable even if there is no space for the hint. */ }
  return pending.then(() => {
    clearPending(key, revision);
    state.product = undefined;
    state.fallback = null;
    state.priorOrder = null;
    state.waiting = false;
  }, async error => {
    clearPending(key, revision);
    if (latest.get(key) === state) {
      state.rejected = true;
      state.product = undefined;
      state.waiting = false;
      let restored = state.fallback;
      let restoredOrder = state.priorOrder;
      let data;
      try {
        const snapshot = await getDocFromCache(ref);
        const cached = snapshot.data();
        if (!snapshot.exists() || cached.posCartRevision?.writer !== writer ||
            cached.posCartRevision?.seq !== state.seq) {
          data = cached;
          restored = cached ? cartWithTimerRules(cached) ?? "[]" : "[]";
          restoredOrder = cached?.posOrder;
        }
      } catch { /* No cached document. Restore the pre-write cart and its identity together. */ }
      if (latest.get(key) === state && !state.superseded) {
        keepOrder(key, restoredOrder, data);
        cacheCart(key, restored);
      }
      state.priorOrder = null;
      state.fallback = null;
      window.alert("Order sync failed. Recheck the table before payment.");
    }
    throw error;
  });
}

// Both carts, their kitchen baselines and the order history must move together.
// Each writeCart keeps its normal optimistic revision and rollback handling.
export async function commitCarts(store, date, changes, addWrites) {
  const batch = writeBatch(store.firestore);
  let finish;
  const committed = new Promise(resolve => { finish = resolve; });
  const writes = [];
  try {
    addWrites?.(batch);
    for (const { key, product, sent, action } of changes) {
      const owner = sent !== '[]' && (action?.transfer || currentOrder(key))?.id;
      batch.set(doc(store, 'TableIsSent', key + '-isSent'), { date, product: sent, ...(owner && { orderId: owner }) });
      writes.push(writeCart(key, doc(store, 'Table', key), { date, product }, null,
        { ...action, batch, committed }));
    }
    finish(batch.commit());
  } catch (error) {
    if (!writes.length) throw error;
    finish(Promise.reject(error));
  }
  await Promise.all(writes);
}

function validCart(raw) {
  try {
    return Array.isArray(JSON.parse(raw));
  } catch {
    return false;
  }
}

// Opening a table must never write a cart to Firestore. A missing local key
// may just mean the shop's initial snapshot hasn't arrived yet.
export async function prepareTableCart(key, load, current) {
  if (validCart(readCart(key))) return;
  let snapshot;
  try {
    snapshot = await load();
  } catch (error) {
    if (!current() || validCart(readCart(key))) return;
    throw error;
  }
  // A live listener can populate the cart while the read is in flight.
  if (!current() || validCart(readCart(key))) return;
  if (!snapshot.exists()) {
    if (snapshot.metadata?.fromCache) throw new Error('Unconfirmed table');
  }
  const data = snapshot.exists() ? snapshot.data() : { product: '[]' };
  const product = cartWithTimerRules(data);
  if (!validCart(product)) throw new Error('Invalid order');
  // Restore the opening identity (or nextOrderId) with the cart, just as
  // the live listener does. Never write an empty cart when opening a table.
  if (!applyCartSnapshot(key, { ...data, product }, snapshot.metadata?.hasPendingWrites)) {
    throw new Error('Stale order');
  }
}
