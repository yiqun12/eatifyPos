import { doc, onSnapshot, runTransaction } from "firebase/firestore";
import { db } from "../firebase/index";

export function parseMenu(key) {
  try {
    const items = JSON.parse(key);
    if (!Array.isArray(items)) return null;
    return items.every(item => item && typeof item === "object" && !Array.isArray(item))
      ? items : null;
  } catch {
    return null;
  }
}

// Only explicit saves enter this queue. Never send the editable localStorage
// copy automatically. One submitted version and one successor suffice.
const prefix = uid => "menu-save:" + encodeURIComponent(uid) + ":";
const slot = (uid, store) => prefix(uid) + store;
const active = new Map();
function pending(uid, store) {
  const value = localStorage.getItem(slot(uid, store));
  if (!value) return null;
  try {
    const entry = JSON.parse(value);
    if (typeof entry?.original === "string" && typeof entry.key === "string" &&
      (entry.next === undefined || typeof entry.next === "string")) return entry;
  } catch {
    // A malformed pending record must never reach a transaction.
  }
  localStorage.removeItem(slot(uid, store));
  alert("Cannot read the pending menu. Review the draft and save again.");
  return null;
}
export const hasMenuSave = (uid, store) => !!localStorage.getItem(slot(uid, store));

export function watchMenuSave(uid, store, notify, onConflict) {
  const id = slot(uid, store);
  const update = event => {
    if (event?.key && event.key !== id) return;
    if (event?.detail?.conflict === id) onConflict(true);
    notify(hasMenuSave(uid, store));
  };
  update();
  window.addEventListener("menu-save", update);
  window.addEventListener("storage", update);
  return () => {
    window.removeEventListener("menu-save", update);
    window.removeEventListener("storage", update);
  };
}

function removePending(id, conflict = false) {
  localStorage.removeItem(id);
  window.dispatchEvent(new CustomEvent("menu-save", { detail: { conflict: conflict ? id : null } }));
}

export function savedMenu(uid, store) {
  const entry = pending(uid, store);
  return entry?.next ?? entry?.key ?? localStorage.getItem("Old_" + store);
}

export function sameMenu(a, b) {
  if (a === b) return true;
  if (typeof a !== "string" || typeof b !== "string") return false;
  try { return JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b)); }
  catch { return false; }
}

export function enqueueMenu(uid, { store, original, key }) {
  const entry = pending(uid, store);
  try {
    localStorage.setItem(slot(uid, store), JSON.stringify(entry ? { ...entry, next: key } : { original, key }));
  } catch {
    alert("Cannot queue this menu. Free up browser storage and save again.");
    return;
  }
  window.dispatchEvent(new Event("menu-save"));
  syncMenu(uid, store);
}

// A server snapshot wakes the queue after a disconnect. A transaction then
// rechecks the menu at commit time, even if another register raced the read.
function syncMenu(uid, store) {
  const id = slot(uid, store);
  if (active.has(id) || !hasMenuSave(uid, store)) return;
  const ref = doc(db, "stripe_customers", uid, "TitleLogoNameContent", store);
  let unsubscribe, timer, sending;
  const stop = () => {
    clearTimeout(timer);
    unsubscribe?.();
    active.delete(id);
  };
  active.set(id, stop);
  function fail(error) {
    if (active.get(id) !== stop) return;
    const current = pending(uid, store);
    if (!current || (sending && (current.original !== sending.original || current.key !== sending.key))) return stop();
    if (["unavailable", "aborted", "deadline-exceeded"].includes(error.code)) {
      unsubscribe?.();
      timer = setTimeout(() => { stop(); syncMenu(uid, store); }, 5000);
      return;
    }
    stop();
    const conflict = error.code === "menu-conflict";
    removePending(id, conflict);
    alert(conflict
      ? "Menu changed on the server. Nothing was overwritten. Copy your edits before using Refresh Data."
      : "Menu save failed. Your local edits are still available. Please review the menu.");
  }
  async function flush(snapshot) {
    if (sending || snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
    try {
      while (active.get(id) === stop) {
        const entry = pending(uid, store);
        if (!entry) return stop();
        sending = entry;
        if (!parseMenu(entry.original) || !parseMenu(entry.key) ||
          (entry.next !== undefined && !parseMenu(entry.next))) throw new Error("Invalid menu");
        await runTransaction(db, async transaction => {
          const remote = (await transaction.get(ref)).data()?.key;
          if (sameMenu(remote, entry.key)) return; // already committed before reload
          if (!sameMenu(remote, entry.original)) {
            throw Object.assign(new Error("Menu changed"), { code: "menu-conflict" });
          }
          if (active.get(id) !== stop) throw new Error("Menu editor closed");
          transaction.update(ref, { key: entry.key });
        });
        if (active.get(id) !== stop) return;
        const current = pending(uid, store);
        if (current?.original !== entry.original || current.key !== entry.key) return stop();
        localStorage.setItem("Old_" + store, entry.key);
        if (current.next && current.next !== entry.key) {
          localStorage.setItem(id, JSON.stringify({ original: entry.key, key: current.next }));
        } else {
          removePending(id);
          stop();
          if (localStorage.getItem(store) === entry.key) alert("Saved Successful");
          return;
        }
      }
    } catch (error) { fail(error); }
  }
  unsubscribe = onSnapshot(ref, { includeMetadataChanges: true }, flush, fail);
}

export function resumeMenuSaves(uid) {
  const start = prefix(uid);
  for (const name of Object.keys(localStorage)) {
    if (name.startsWith(start)) syncMenu(uid, name.slice(start.length));
  }
  return () => {
    for (const [id, stop] of active) if (id.startsWith(start)) stop();
  };
}
