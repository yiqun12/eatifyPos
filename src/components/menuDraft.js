import { parseMenu, enqueueMenu, sameMenu, savedMenu } from "./menuSync";


export function cachedMenu(store, uid) {
  const key = localStorage.getItem(store);
  const original = savedMenu(uid, store);
  const items = parseMenu(key);
  const saved = parseMenu(original);
  // Older clients wrote [] before the first read finished.
  if (!items || !saved || (!items.length && saved.length)) return null;
  return items;
}

export function menuChanges(draft) {
  if (!draft) return null;
  const original = savedMenu(draft.uid, draft.store);
  if (sameMenu(original, draft.key) || !parseMenu(original)) return null;
  const changes = { ...draft, original };
  return isCurrentDraft(changes) ? changes : null;
}

export function isCurrentDraft({ uid, store, key, original }) {
  return localStorage.getItem(store) === key &&
    savedMenu(uid, store) === original;
}

export function saveMenu(uid, draft) {
  if (!draft || uid !== draft.uid || !isCurrentDraft(draft)) {
    alert("Menu changed. Please review it before saving.");
    return;
  }
  enqueueMenu(uid, draft);
}
