import { tableRunning } from './tableTimer';

export function paymentAllowed(store, product, expected) {
  if ((expected !== undefined && product !== expected) || !product || product === '[]') {
    window.alert('Table changed. Close payment and review the order before collecting.');
    return false;
  }
  if (JSON.parse(product).some(row => tableRunning(store, row))) {
    window.alert('End all timed items before payment.');
    return false;
  }
  return true;
}

// The reader may already have charged the customer. A late success callback
// must never clear newly added items or invite a retry of the same payment.
export function canCloseAfterCard(current, charged) {
  if (current === charged) return true;
  window.alert('Card payment received. The table changed during payment. Cart kept for review. Check the receipt before collecting any balance.');
  return false;
}
