import { runTransaction, waitForPendingWrites } from 'firebase/firestore';
import { cacheCart, readCart } from './cartRevision';
import { calculatePriceForBillingRule, customTimerConfig } from './components/TableTimingModal';

function rowsOf(product) {
  if (typeof product !== 'string' || !product.includes('"posTimer"')) return [];
  try {
    const rows = JSON.parse(product);
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}

function autoTimer(row) {
  const t = row?.posTimer;
  return row?.isTableItem && row.count && t?.action === 'Auto Checkout' &&
    Number.isFinite(t.timerSetAt) && t.timerSetAt > 0 && Number.isFinite(t.absoluteEndTime) &&
    t.absoluteEndTime > t.timerSetAt && Number.isFinite(t.hourlyRate) && t.hourlyRate > 0;
}

// Match one opening, never a replacement item on the original table. Bill the
// scheduled duration even when a browser wakes up after the deadline.
function settle(product, opening) {
  const rows = rowsOf(product);
  const row = rows.find(r => r?.id === opening.id && r.count === opening.count);
  if (!autoTimer(row)) return;
  const t = row.posTimer;
  if (t.timerSetAt !== opening.start || t.absoluteEndTime !== opening.end) return;
  const minutes = Math.floor((t.absoluteEndTime - t.timerSetAt) / 60000);
  const price = calculatePriceForBillingRule(minutes, t.hourlyRate, t.billingRule, customTimerConfig(t));
  if (!Number.isFinite(price)) return;
  row.subtotal = price;
  row.itemTotalPrice = Math.round(price * (row.quantity || 1) * 100) / 100;
  row.posTimer = null;
  return JSON.stringify(rows);
}

// One scheduler per store subscription. Firestore retries a transaction if a
// second browser changes the order between reading it and committing the fee.
export function createTableTimers(db, refresh) {
  const tables = new Map();
  function clear(key) {
    tables.get(key)?.forEach(job => clearTimeout(job.id));
    tables.delete(key);
  }

  function update(ref, product) {
    clear(ref.id);
    const jobs = new Set();
    for (const row of rowsOf(product).filter(autoTimer)) {
      const opening = { id: row.id, count: row.count, start: row.posTimer.timerSetAt, end: row.posTimer.absoluteEndTime };
      const current = () => tables.get(ref.id) === jobs;
      const job = { id: null, waiting: false, retry: 1000, run };
      async function run() {
        if (!current()) return;
        if (Date.now() < opening.end) {
          job.id = setTimeout(job.run, Math.min(opening.end - Date.now(), 2147483647));
          return;
        }
        job.waiting = false;
        // Offline, show the fee immediately without enqueuing a stale full
        // cart that could overwrite a payment made by another browser.
        if (!navigator.onLine) {
          const next = settle(readCart(ref.id), opening);
          if (next) {
            cacheCart(ref.id, next);
            refresh();
          }
          job.waiting = true;
          return;
        }
        try {
          // A table created offline may not exist on the server yet.
          await waitForPendingWrites(db);
          if (!current()) return;
          await runTransaction(db, async tx => {
            const snap = await tx.get(ref);
            if (!current() || !snap.exists()) return;
            const next = settle(snap.data().product, opening);
            if (next) tx.update(ref, { product: next, posCartRevision: null });
          });
        } catch (error) {
          if (current()) {
            console.warn('Retrying table timer after sync failure', error);
            job.id = setTimeout(run, job.retry);
            job.retry = Math.min(60000, job.retry * 2);
          }
          return;
        }
        jobs.delete(job);
        if (!jobs.size && current()) tables.delete(ref.id);
      }
      jobs.add(job);
      job.id = setTimeout(job.run, Math.max(0, Math.min(opening.end - Date.now(), 2147483647)));
    }
    if (jobs.size) tables.set(ref.id, jobs);
  }

  const reconnect = () => tables.forEach(jobs => jobs.forEach(job => {
    if (job.waiting) job.run();
  }));
  window.addEventListener('online', reconnect);
  return { update, clear, dispose() {
    window.removeEventListener('online', reconnect);
    tables.forEach((_, key) => clear(key));
  }};
}
