import { v4 as uuid } from 'uuid';
import { BILLING_RULES, calculatePriceForBillingRule, customTimerConfig } from './billingRules';

// Embedded in the cart row. Its count identifies the session across moves,
// independently of the business-day number or the table currently displaying it.
const REGISTER = 'posTimerRegister';

export function billingSettings(billingRule, first, initial, subsequent) {
  if (billingRule !== BILLING_RULES.CUSTOM_RULE) return { billingRule };
  const valid = n => Number.isSafeInteger(Number(n)) && Number(n) > 0;
  if (![30, 60].includes(Number(first)) || !valid(initial) || !valid(subsequent)) return null;
  return { billingRule, customFirstBlockDuration: Number(first),
    customInitialSegmentMinutes: Number(initial), customSubsequentSegmentMinutes: Number(subsequent) };
}

export function startTiming(rate, settings, action, minutes) {
  let register = localStorage.getItem(REGISTER);
  if (!register) {
    register = uuid();
    localStorage.setItem(REGISTER, register);
  }
  const startedAt = Date.now();
  return { register, startedAt, rate, ...settings,
    ...(action && { action, dueAt: startedAt + minutes * 60000 }) };
}

export function isOwner(timer) {
  return timer && timer.register === localStorage.getItem(REGISTER);
}

export function running(store, row) {
  if (row.posTimer !== undefined) return !!row.posTimer;
  // Pre-upgrade carts have local start times only.
  return !!(row.isTableItem && row.attributeSelected?.['开台商品'] &&
    localStorage.getItem(`${store}-${row.id}-${row.count}-isSent_startTime`));
}

export function paymentAllowed(store, product, expected) {
  if ((expected !== undefined && product !== expected) || !product || product === '[]') {
    window.alert('Table changed. Close payment and review the order before collecting.');
    return false;
  }
  if (JSON.parse(product).some(row => running(store, row))) {
    window.alert('End all timed items on the original register before payment.');
    return false;
  }
  return true;
}

export function endTimedRow(row, fee) {
  return { ...row, posTimer: null, subtotal: fee,
    itemTotalPrice: Math.round(fee * Number(row.quantity) * 100) / 100 };
}

// Use the scheduled end, even when a sleeping tab wakes after the deadline.
// Continue Billing removes the reminder but keeps the running session.
export function expireRow(row, now) {
  const timer = row.posTimer;
  if (!timer?.dueAt || timer.dueAt > now || !isOwner(timer)) return row;
  const { dueAt, action, ...ongoing } = timer;
  if (action !== 'Auto Checkout') return { ...row, posTimer: ongoing };
  const minutes = Math.floor((dueAt - timer.startedAt) / 60000);
  const fee = calculatePriceForBillingRule(minutes, timer.rate, timer.billingRule, customTimerConfig(timer));
  return endTimedRow(row, fee);
}

// The reader may already have charged the customer. A late success callback
// must never clear newly added items or invite a retry of the same payment.
export function canCloseAfterCard(current, charged) {
  if (current === charged) return true;
  window.alert('Card payment received. The table changed during payment. Cart kept for review. Check the receipt before collecting any balance.');
  return false;
}
