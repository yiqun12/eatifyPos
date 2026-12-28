import { getDocFromCache } from "firebase/firestore";

// Revisions are comparable only within this page, never across devices.
const writer = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
const latest = new Map();
const volatile = new Map();
let seq = 0;
let warned = false;

export function readCart(key) {
  return volatile.get(key) ?? localStorage.getItem(key);
}

export function cacheCart(key, product) {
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

export function applyCartSnapshot(key, data) {
  const state = latest.get(key);
  const revision = data.posCartRevision;
  if (state) {
    if (revision?.writer === writer) {
      if (revision.seq !== state.seq || state.rejected || state.superseded) return false;
      state.waiting = false;
    } else {
      if (state.waiting) return false;
      state.superseded = true;
    }
  }
  cacheCart(key, data.product);
  return true;
}

export function writeCart(key, ref, data, setDoc) {
  const previous = latest.get(key);
  const revision = { writer, seq: ++seq };
  const state = {
    seq, waiting: true,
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
  cacheCart(key, data.product);
  return pending.then(() => {
    state.fallback = null;
    state.waiting = false;
  }, async error => {
    if (latest.get(key) === state) {
      state.rejected = true;
      state.waiting = false;
      let restored = state.fallback;
      try {
        const snapshot = await getDocFromCache(ref);
        if (!snapshot.exists()) restored = "[]";
        else if (snapshot.data().posCartRevision?.writer !== writer ||
                 snapshot.data().posCartRevision?.seq !== state.seq) {
          restored = snapshot.data().product;
        }
      } catch { /* No cached document. Fall back to the pre-write cart. */ }
      if (latest.get(key) === state && !state.superseded) cacheCart(key, restored);
      state.fallback = null;
      window.alert("Order sync failed. Recheck the table before payment.");
    }
    throw error;
  });
}
