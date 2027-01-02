import { cartWithTimerRules } from './tableTimer';
import { getDocFromCache } from "firebase/firestore";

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
  cacheCart(key, data.product);
  return true;
}

// A server transaction can otherwise read the cart before the last tap arrives.
export function pendingCartWrite(key) {
  return latest.get(key)?.pending;
}

export function writeCart(key, ref, data, setDoc) {
  const previous = latest.get(key);
  const revision = { writer, seq: ++seq };
  const state = {
    seq, waiting: true, product: data.product,
    fallback: previous?.fallback ?? readCart(key) ?? "[]"
  };
  latest.set(key, state);
  let pending;
  try {
    pending = setDoc(ref, { ...data, posCartRevision: revision });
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
  state.pending = pending;
  return pending.then(() => {
    state.pending = undefined;
    clearPending(key, revision);
    state.product = undefined;
    state.fallback = null;
    state.waiting = false;
  }, async error => {
    state.pending = undefined;
    clearPending(key, revision);
    if (latest.get(key) === state) {
      state.rejected = true;
      state.product = undefined;
      state.waiting = false;
      let restored = state.fallback;
      try {
        const snapshot = await getDocFromCache(ref);
        if (!snapshot.exists()) restored = "[]";
        else if (snapshot.data().posCartRevision?.writer !== writer ||
                 snapshot.data().posCartRevision?.seq !== state.seq) {
          restored = cartWithTimerRules(snapshot.data());
        }
      } catch { /* No cached document. Fall back to the pre-write cart. */ }
      if (latest.get(key) === state && !state.superseded) cacheCart(key, restored);
      state.fallback = null;
      window.alert("Order sync failed. Recheck the table before payment.");
    }
    throw error;
  });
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
    cacheCart(key, '[]');
    return;
  }
  const data = snapshot.data();
  const product = cartWithTimerRules(data);
  if (!validCart(product)) throw new Error('Invalid order');
  cacheCart(key, product);
}
