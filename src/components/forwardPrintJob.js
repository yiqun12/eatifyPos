// Firestore delivers the same document to multiple tabs. A read/write
// transaction serializes them, including delayed snapshots after a tab closes.
// Keep only job identifiers; explicit reprints have new document IDs.
export function forwardPrintJob(job, send) {
  return new Promise(resolve => {
    let handled = false;
    const unavailable = () => {
      if (!handled) {
        handled = true;
        console.warn('Print deduplication unavailable.');
        send();
      }
      resolve();
    };
    let request;
    try {
      request = indexedDB.open('eatify-print-jobs', 1);
    } catch {
      unavailable();
      return;
    }
    request.onupgradeneeded = () => request.result.createObjectStore('jobs');
    request.onerror = unavailable;
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('jobs', 'readwrite');
      const jobs = tx.objectStore('jobs');
      tx.oncomplete = () => resolve();
      tx.onabort = unavailable;
      const read = jobs.get('recent');
      read.onsuccess = () => {
        const recent = Array.isArray(read.result) ? read.result : [];
        handled = true;
        if (recent.includes(job) || !send()) return;
        jobs.put([...recent.slice(-127), job], 'recent');
      };
      db.close(); // Close once this transaction completes.
    };
  });
}
