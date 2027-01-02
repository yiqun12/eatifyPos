import { runTransaction, waitForPendingWrites } from 'firebase/firestore';
import { tableNow, hasClockSample } from './tableClock';
import { cartWithTimerRules } from './tableTimer';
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
function settle(rows, opening) {
  const row = rows.find(r => r?.id === opening.id && r.count === opening.count);
  if (!autoTimer(row)) return false;
  const t = row.posTimer;
  if (t.timerSetAt !== opening.start || t.absoluteEndTime !== opening.end) return false;
  const minutes = Math.floor((t.absoluteEndTime - t.timerSetAt) / 60000);
  const price = calculatePriceForBillingRule(minutes, t.hourlyRate, t.billingRule, customTimerConfig(t));
  if (!Number.isFinite(price)) return false;
  row.subtotal = price;
  row.itemTotalPrice = Math.round(price * (row.quantity || 1) * 100) / 100;
  row.posTimer = null;
  return true;
}

// Only auto checkout needs a deadline. Live prices use the saved start and rate.
export function createTableTimers(db, refresh, waitForClock = false) {
  const jobs = new Set();
  const clockGrace = performance.now() + 3000;
  function clear(key) {
    for (const job of jobs) {
      if (job.key !== key) continue;
      clearTimeout(job.timeout);
      jobs.delete(job);
    }
  }

  function schedule(ref, opening) {
    const job = { key: ref.id, arm, expire };
    jobs.add(job);
    let retry = 1000;

    function arm() {
      if (job.syncing) return;
      clearTimeout(job.timeout);
      const grace = waitForClock && navigator.onLine && !hasClockSample()
        ? clockGrace - performance.now() : 0;
      const delay = Math.max(0, grace, opening.end - tableNow());
      job.timeout = setTimeout(expire, Math.min(delay, 2147483647));
    }

    async function expire() {
      if (!jobs.has(job) || job.syncing) return;
      if (tableNow() < opening.end) return arm();
      clearTimeout(job.timeout);
      const local = rowsOf(readCart(ref.id));
      if (settle(local, opening)) {
        cacheCart(ref.id, JSON.stringify(local));
        refresh();
      }
      if (!navigator.onLine) return;
      job.syncing = true;
      try {
        await waitForPendingWrites(db);
        if (!jobs.has(job)) return;
        await runTransaction(db, async tx => {
          const snap = await tx.get(ref);
          if (!jobs.has(job) || !snap.exists()) return;
          const rows = rowsOf(cartWithTimerRules(snap.data()));
          if (settle(rows, opening)) tx.update(ref, { product: JSON.stringify(rows), posCartRevision: null });
        });
        jobs.delete(job);
      } catch (error) {
        if (!jobs.has(job)) return;
        console.warn('Retrying table timer after sync failure', error);
        job.timeout = setTimeout(expire, retry);
        retry = Math.min(60000, retry * 2);
      } finally {
        job.syncing = false;
      }
    }
    arm();
  }

  const reconnect = () => jobs.forEach(job => job.expire());
  window.addEventListener('online', reconnect);
  return {
    update(ref, product) {
      clear(ref.id);
      for (const row of rowsOf(product).filter(autoTimer)) {
        schedule(ref, { id: row.id, count: row.count,
          start: row.posTimer.timerSetAt, end: row.posTimer.absoluteEndTime });
      }
    },
    clear,
    reschedule: () => jobs.forEach(job => job.arm()),
    dispose() {
      window.removeEventListener('online', reconnect);
      jobs.forEach(job => clear(job.key));
    }
  };
}
