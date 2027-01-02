import { collection, limit, onSnapshot, orderBy, query, startAfter, Timestamp, where } from 'firebase/firestore';
import { tableNow } from './tableClock';

// Only the server defines the boundary between existing jobs and new ones.
// Subscribe to the tail first, then follow everything past that cursor. This
// also covers a burst of jobs between attaching the two listeners.
export function listenKitchen(db, uid, store, type, deliver) {
  const source = collection(db, 'stripe_customers', uid, 'TitleLogoNameContent', store, type);
  const seen = new Set();
  // A tab reloaded while offline can receive its pending local write again.
  const storageKey = JSON.stringify(['kitchen-recent', uid, store, type]);
  try {
    for (const id of JSON.parse(sessionStorage.getItem(storageKey) || '[]')) seen.add(id);
  } catch { /* Use the in-memory set when storage isn't available. */ }
  const dispatch = snapshot => {
    if (seen.has(snapshot.id)) return;
    deliver(type, snapshot.data());
    seen.add(snapshot.id);
    if (seen.size > 128) seen.delete(seen.values().next().value);
    try { sessionStorage.setItem(storageKey, JSON.stringify([...seen])); }
    catch { /* The in-memory guard is still active. */ }
  };
  const fail = error => console.error('Kitchen listener failed', error);
  let follow;
  const bootstrap = onSnapshot(query(source, orderBy('queuedAt', 'desc'), limit(1)),
    { includeMetadataChanges: true }, snapshot => {
      const head = snapshot.docs[0];
      // An offline register must be able to print without a server response.
      if (head?.metadata.hasPendingWrites) dispatch(head);
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites || follow) return;
      const cursor = head?.data().queuedAt ?? new Timestamp(0, 0);
      // A timestamp inequality excludes pending serverTimestamp placeholders.
      // A cursor also includes the local writes while the device is offline.
      follow = onSnapshot(query(source, orderBy('queuedAt'), startAfter(cursor)), changes => {
        for (const change of changes.docChanges()) {
          if (change.type === 'added') dispatch(change.doc);
        }
      }, fail);
      bootstrap();
    }, fail);

  // Older registers do not set queuedAt. Never dispatch a new job via both paths,
  // including pending writes whose server timestamp is still null.
  const date = new Date(tableNow()).toISOString().slice(0, 22).replace(/[T:.]/g, '-');
  const legacy = onSnapshot(query(source, where('date', '>', date)), snapshot => {
    for (const change of snapshot.docChanges()) {
      if (change.type === 'added' && !('queuedAt' in change.doc.data())) dispatch(change.doc);
    }
  }, fail);
  return () => {
    bootstrap();
    follow?.();
    legacy();
  };
}
