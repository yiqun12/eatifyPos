import { doc, updateDoc } from "firebase/firestore";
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

export function cachedMenu(store) {
  const key = localStorage.getItem(store);
  const original = localStorage.getItem("Old_" + store);
  const items = parseMenu(key);
  const saved = parseMenu(original);
  // Older clients wrote [] before the first read finished.
  if (!items || !saved || (!items.length && saved.length)) return null;
  return items;
}

export function menuChanges(draft) {
  if (!draft) return null;
  const original = localStorage.getItem("Old_" + draft.store);
  if (original === draft.key || !parseMenu(original)) return null;
  const changes = { ...draft, original };
  return isCurrentDraft(changes) ? changes : null;
}

export function isCurrentDraft({ store, key, original }) {
  return localStorage.getItem(store) === key &&
    localStorage.getItem("Old_" + store) === original;
}

export async function saveMenu(uid, draft) {
  if (!draft || !isCurrentDraft(draft)) {
    alert("Menu changed. Please review it before saving.");
    return;
  }
  const { store, key } = draft;
  await updateDoc(doc(db, "stripe_customers", uid, "TitleLogoNameContent", store), { key });
  localStorage.setItem("Old_" + store, key);
  alert("Saved Successful");
}
