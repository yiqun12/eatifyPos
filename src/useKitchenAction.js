import { pendingOpeningRemoval } from './cancelTableOpening';
import { useLayoutEffect, useRef } from 'react';
import { doc, getDocFromCache, getDocFromServer } from 'firebase/firestore';
import { useLanguage } from './Language';
import { readCart } from './cartRevision';
import { cartWithTimerRules } from './tableTimer';
import { sendKitchenOrder } from './kitchenOrder';

const checking = new Set();

function storedHistory(snapshot) {
  const data = snapshot.data();
  const product = data?.product;
  if (typeof product !== 'string') throw new Error('Invalid kitchen history');
  return { product, revision: data.kitchenRevision || data.date };
}

async function serverHistory(ref) {
  if (navigator.onLine === false) return null;
  let timer, snapshot;
  try {
    snapshot = await Promise.race([
      getDocFromServer(ref),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 1500); })
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  if (!snapshot || snapshot.metadata.fromCache) return null;
  return snapshot.exists() ? storedHistory(snapshot) : { product: '[]' };
}

// Table and TableIsSent may reach localStorage in separate callbacks. Consult
// the local Firestore client (including queued offline writes) before diffing.
async function kitchenHistory(shop, key, raw, hasDishes) {
  const sentKey = key + '-isSent';
  const ref = doc(shop, 'TableIsSent', sentKey);
  const [table, sent] = await Promise.all([
    getDocFromCache(doc(shop, 'Table', key)).catch(() => null),
    getDocFromCache(ref).catch(() => null)
  ]);
  if (table?.exists() && cartWithTimerRules(table.data()) !== raw) {
    throw new Error('Table changed during kitchen sync');
  }
  if (sent?.exists()) return storedHistory(sent);
  const local = localStorage.getItem(sentKey);
  if (local !== null) return { product: local };
  // A genuinely empty desk needs no ticket or server read.
  if (!hasDishes) return null;
  return serverHistory(ref);
}

export function useKitchenAction(db, uid, store, table, clean) {
  const { isChinese } = useLanguage();
  const current = useRef(null);
  useLayoutEffect(() => {
    current.current = {};
    return () => { current.current = null; };
  }, [uid, store, table]);

  return async (proceed, stillOpen = () => true) => {
    const session = current.current;
    const key = store + '-' + table;
    const id = JSON.stringify([uid, store, table]);
    if (!session || !table || !uid || !store || checking.has(id)) return;
    checking.add(id);
    const active = () => current.current === session && stillOpen();
    try {
      const removal = pendingOpeningRemoval(key);
      if (removal) await removal;
      if (!active()) return;
      const raw = readCart(key);
      const cart = JSON.parse(raw);
      if (!Array.isArray(cart)) throw new Error('Missing order');
      const sentKey = key + '-isSent';
      const before = localStorage.getItem(sentKey);
      if (before !== raw) {
        const shop = doc(db, 'stripe_customers', uid, 'TitleLogoNameContent', store);
        const hasDishes = cart.length > 0;
        const baseline = await kitchenHistory(shop, key, raw, hasDishes);
        let history = baseline?.product ?? null;
        if (!active()) return;
        if (readCart(key) !== raw) throw new Error('Order changed');
        const latest = localStorage.getItem(sentKey);
        if (history !== null && latest !== before && latest !== history) throw new Error('Kitchen history changed');
        if (history === null && latest !== null) history = latest;
        if (history === null && hasDishes) {
          const message = isChinese
            ? `无法核实 ${table} 桌的厨房记录。确认会将整桌菜品送厨，可能重复出单。取消可保留订单，核对后再试。`
            : `Cannot verify kitchen history for ${table}. Send the entire order? This may duplicate tickets. Cancel to keep the order and review it.`;
          if (!window.confirm(message)) return;
          history = '[]';
        }
        if (!active()) return;
        if (readCart(key) !== raw || localStorage.getItem(sentKey) !== latest) {
          throw new Error('Table changed during confirmation');
        }
        if (history !== null) sendKitchenOrder(db, uid, store, table, cart, clean, history, baseline?.revision);
      }
      const timeKey = sentKey + '_startTime';
      if (cart.length && !localStorage.getItem(timeKey)) {
        try { localStorage.setItem(timeKey, String(Date.now())); }
        catch { /* A full cache cannot undo a queued kitchen ticket. */ }
      }
    } catch (error) {
      console.error('Kitchen check failed', error);
      if (active()) window.alert(isChinese ? '请核对订单和厨房记录后重试。' : 'Check the order and kitchen history before trying again.');
      return;
    } finally {
      checking.delete(id);
    }
    if (active()) proceed();
  };
}
