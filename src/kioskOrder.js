import { isKitchenItem } from './kitchenOrder';
import { doc, runTransaction, serverTimestamp } from 'firebase/firestore';

// The notification remains after confirmation. It also protects payments
// processed by older versions that used random IDs for the printer jobs.
export function finishKioskOrder(db, uid, store, orderId, order) {
  const shop = doc(db, 'stripe_customers', uid, 'TitleLogoNameContent', store);
  const notification = doc(shop, 'PendingDineInOrder', orderId);
  return runTransaction(db, async tx => {
    if ((await tx.get(notification)).exists()) return;
    const { date, items, table, amount, serviceFee, localDate } = order;
    const kitchen = { date, data: items, selectedTable: table };
    const receipt = { ...kitchen, discount: 0, service_fee: serviceFee, total: amount };
    const dishes = items.filter(isKitchenItem);
    if (dishes.length) tx.set(doc(shop, 'SendToKitchen', orderId), {
      ...kitchen, data: dishes, queuedAt: serverTimestamp()
    });
    tx.set(doc(shop, 'CustomerReceipt', orderId), receipt);
    tx.set(doc(shop, 'MerchantReceipt', orderId), receipt);
    tx.set(notification, {
      store, stripe_account_store_owner: uid, items, date: localDate,
      amount, Status: 'Paid', table, username: 'kiosk', isConfirm: false
    });
  });
}
