import { runTransaction, waitForPendingWrites } from 'firebase/firestore';
import { tableNow, hasClockSample } from './tableClock';
import { applyRules, finishRules, pendingRules, stageRule } from './tableRuleEdits';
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

// One scheduler per store subscription. Local expiry has its own deadline,
// independent of a blocked write or an in-flight rule transaction.
export function createTableTimers(db, refresh, waitForClock = false) {
  const tables = new Map();
  const clockGrace = performance.now() + 3000;
  function clear(key) {
    const table = tables.get(key);
    if (!table) return;
    clearTimeout(table.deadline);
    clearTimeout(table.retry);
    tables.delete(key);
  }

  function update(ref, product) {
    clear(ref.id);
    const rows = rowsOf(product);
    const edits = pendingRules(ref);
    if (applyRules(rows, edits)) cacheCart(ref.id, JSON.stringify(rows));
    const openings = rows.filter(autoTimer).map(row => ({
      id: row.id, count: row.count, start: row.posTimer.timerSetAt, end: row.posTimer.absoluteEndTime
    })).sort((a, b) => a.end - b.end);
    if (!openings.length && !edits.length) return;

    const table = { schedule, sync };
    tables.set(ref.id, table);
    const current = () => tables.get(ref.id) === table;
    let due = [], busy = false, backoff = 1000;

    function schedule() {
      clearTimeout(table.deadline);
      if (!openings.length) return;
      // A fresh browser can receive cached orders before Firebase time.
      const grace = waitForClock && navigator.onLine && !hasClockSample()
        ? clockGrace - performance.now() : 0;
      const delay = Math.max(0, grace, openings[0].end - tableNow());
      table.deadline = setTimeout(expire, Math.min(delay, 2147483647));
    }

    function expire() {
      if (!current()) return;
      const local = rowsOf(readCart(ref.id));
      let changed = false;
      while (openings.length && openings[0].end <= tableNow()) {
        const opening = openings.shift();
        due.push(opening);
        if (settle(local, opening)) changed = true;
      }
      if (changed) {
        cacheCart(ref.id, JSON.stringify(local));
        refresh();
      }
      schedule();
      sync();
    }

    async function sync() {
      if (!current() || busy || !navigator.onLine || (!due.length && !edits.length)) return;
      clearTimeout(table.retry);
      busy = true;
      const batch = due;
      due = [];
      try {
        await waitForPendingWrites(db);
        if (!current()) return;
        await runTransaction(db, async tx => {
          const snap = await tx.get(ref);
          if (!current() || !snap.exists()) return;
          const live = rowsOf(snap.data().product);
          let changed = applyRules(live, edits);
          for (const opening of batch) {
            if (settle(live, opening)) changed = true;
          }
          if (changed) tx.update(ref, { product: JSON.stringify(live), posCartRevision: null });
        });
        // The transaction callback can return without writing if a snapshot
        // replaced this job (or the user switched stores) during tx.get.
        if (!current()) return;
        finishRules(ref, edits);
        edits.length = 0;
      } catch (error) {
        if (current()) {
          due.unshift(...batch);
          console.warn('Retrying table timer after sync failure', error);
          table.retry = setTimeout(sync, backoff);
          backoff = Math.min(60000, backoff * 2);
        }
        return;
      } finally {
        busy = false;
      }
      if (!current()) return;
      if (due.length) sync();
      else if (!openings.length) clear(ref.id);
    }
    schedule();
    if (edits.length) sync();
  }

  function changeRule(ref, item, settings) {
    const product = readCart(ref.id);
    const row = rowsOf(product).find(r => r?.id === item.id && r.count === item.count);
    if (!row?.posTimer || row.posTimer.timerSetAt !== item.posTimer?.timerSetAt) return;
    stageRule(ref, row, settings);
    update(ref, product);
    refresh();
  }

  const reconnect = () => tables.forEach(table => table.sync());
  window.addEventListener('online', reconnect);
  return { update, clear, changeRule,
    removed(ref) {
      clear(ref.id);
      finishRules(ref, pendingRules(ref));
    },
    reschedule: () => tables.forEach(table => table.schedule()),
    dispose() {
      window.removeEventListener('online', reconnect);
      tables.forEach((_, key) => clear(key));
    }
  };
}
