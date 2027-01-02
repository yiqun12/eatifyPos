// localStorage can acknowledge a write before Chrome flushes it to disk.
// Keep only unconfirmed checkouts here, keyed by the original receipt path.
let connection;
function database() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open('eatify-checkout', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('pending', { keyPath: 'name' });
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); connection = null; };
        db.onclose = () => { connection = null; };
        resolve(db);
      };
    }).catch(error => { connection = null; throw error; });
  }
  return connection;
}

async function transact(mode, action) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pending', mode, { durability: 'strict' });
    const request = action(tx.objectStore('pending'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error || new Error('Checkout storage aborted'));
  });
}

export function journalCheckout(name, raw) {
  if (typeof indexedDB === 'undefined') return null;
  return transact('readwrite', store => store.put({ name, raw }));
}

export function forgetCheckout(name) {
  if (typeof indexedDB === 'undefined') return;
  transact('readwrite', store => store.delete(name)).catch(error => console.warn('Checkout cleanup failed', error));
}

export async function restoreCheckouts(prefix) {
  if (typeof indexedDB === 'undefined') return;
  const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
  const entries = await transact('readonly', store => store.getAll(range));
  for (const { name, raw } of entries) {
    const current = localStorage.getItem(name);
    if (!current) {
      localStorage.setItem(name, raw);
    } else if (current !== raw) {
      // A crash may have flushed only one copy of the server-only flag.
      // Never downgrade online recovery or replace another checkout.
      const stored = JSON.parse(raw);
      const local = JSON.parse(current);
      if (stored.requireServer && !local.requireServer &&
          stored.savedAt === local.savedAt && stored.product === local.product &&
          JSON.stringify(stored.payment) === JSON.stringify(local.payment)) {
        localStorage.setItem(name, JSON.stringify({ ...local, requireServer: true }));
      }
    }
  }
}
