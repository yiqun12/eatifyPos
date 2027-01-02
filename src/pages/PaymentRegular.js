import React, { useEffect, useMemo, useRef, useState } from 'react';
import 'bootstrap/dist/css/bootstrap.min.css';
import { useLanguage } from '../Language';
import firebase from 'firebase/compat/app';
import { collection, doc, getDocFromServer, onSnapshot, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { db } from '../firebase/index';
import { useUserContext } from '../context/userContext';
import { currentOrder } from '../serviceOrders';
import { writeCart, readCart } from '../cartRevision';
import { paymentAllowed, canCloseAfterCard } from '../paymentGuard';
import { acceptReaderReceipt, retryWarning, rememberPending, reserveReader } from '../checkoutGuard';
import myImage from '../components/check-mark.png';

export default function PaymentComponent(props) {
  return <Reader key={JSON.stringify([props.storeID, props.selectedTable, props.containerId])} {...props} />;
}

function Reader({ expectedCart, setDiscount, setTips, setExtra, setInputValue, setProducts,
  setIsPaymentClick, isPaymentClick, received, setReceived, selectedTable, storeID,
  chargeAmount, connected_stripe_account_id, discount, service_fee, totalPrice,
  split = false, subtotal, checkout_JSON, setIsPaidArray, containerId }) {
  const { t } = useLanguage();
  const { user } = useUserContext();
  const store = useMemo(() => doc(db, 'stripe_customers', user.uid, 'TitleLogoNameContent', storeID), [user.uid, storeID]);
  const key = storeID + '-' + selectedTable;
  const [order] = useState(() => currentOrder(key));
  const [items, setItems] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [intent, setIntent] = useState(null);
  const [previousId, setPreviousId] = useState();
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(!!order);
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const sending = useRef(false);
  const dispatched = useRef(null);
  const mounted = useRef(false);
  const reader = items.find(item => item.id === selectedId)?.readerId;

  useEffect(() => {
    mounted.current = true;
    const stop = onSnapshot(collection(store, 'terminals'), snapshot => {
      const list = snapshot.docs.map(d => ({ ...d.data(), id: d.id }))
        .sort((a, b) => b.date.localeCompare(a.date));
      setItems(list);
      setSelectedId(old => list.some(item => item.id === old) ? old : list[0]?.id);
    }, () => setError('Cannot load card readers.'));
    return () => { mounted.current = false; stop(); };
  }, [store]);

  // A closed dialog is not proof of a canceled payment. Resume only the
  // recorded attempt and never send a new reader command on mount.
  useEffect(() => {
    if (!order) return;
    let active = true;
    const ticket = doc(store, 'Orders', order.id);
    getDocFromServer(ticket).then(snapshot => {
      if (!active) return;
      const record = snapshot.data();
      if (record?.state !== 'Open') throw new Error();
      const pending = record.pendingCard;
      if (pending) {
        rememberPending(ticket, pending.id);
        setPreviousId(pending.id);
        // Only resume a listener for this payment mode and split group.
        if (!!pending.split === split && (!split || pending.group === String(containerId))) {
          setIntent(pending);
          setIsPaymentClick(true);
        }
      }
      setChecking(false);
    }).catch(() => { if (active) setError('Cannot verify this open order. Check the connection and reopen Card Pay.'); });
    return () => { active = false; };
  }, [store, order, split, containerId, setIsPaymentClick]);

  async function makePayment() {
    if (checking || confirmed || received || resetting || sending.current || !reader) return;
    const source = readCart(key);
    if (!paymentAllowed(storeID, source, expectedCart)) return;
    sending.current = true;
    setBusy(true);
    setError('');
    setIsPaymentClick(true);
    try {
      const amount = Math.round(chargeAmount * 100);
      const { data } = await firebase.functions().httpsCallable('createPaymentIntent')({
        amount, connected_stripe_account_id, storeID, selectedTable, discount, service_fee,
        receipt_JSON: split ? JSON.stringify(checkout_JSON) : source,
        ...(split && { mode: 'split' }), ...(order && { posOrder: order }),
        uid: user.uid, user_email: user.email
      });
      if (!mounted.current || !paymentAllowed(storeID, readCart(key), source)) return;
      if (!data?.id || currentOrder(key)?.id !== order?.id) throw new Error();
      const paid = split ? Number(localStorage.getItem('splitSubtotalCurrentPrice')) + Number(subtotal) : 0;
      const request = {
        id: data.id, readerId: reader, amount, split,
        partial: split && paid !== Number(localStorage.getItem('splitSubtotalTotalPrice')),
        ...(split && { group: String(containerId), paid })
      };
      const attempt = order ? await reserveReader(store, selectedTable, order, source, request, previousId) : { ...request, source };
      setPreviousId(attempt.id);
      setIntent(attempt);
      // A reader command can outlive this dialog. Only the latest attempt
      // may report an error here. Its receipt is handled by the listener.
      dispatched.current = attempt.id;
      firebase.functions().httpsCallable('processPayment')({
        reader_id: reader, payment_intent_id: attempt.id, connected_stripe_account_id, amount: totalPrice
      }).catch(() => {
        if (mounted.current && dispatched.current === attempt.id) {
          setError('Payment not confirmed. Check the reader and Daily Revenue before retrying.');
        }
      });
    } catch (e) {
      setError('Payment not confirmed. Check the reader and Daily Revenue before retrying.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function cancelPayment() {
    setResetting(true);
    try {
      await firebase.functions().httpsCallable('cancelAction')({
        reader_id: intent?.readerId || reader, connected_stripe_account_id, storeID
      });
      // This endpoint addresses a reader, not a particular payment intent.
      // Do not release an unresolved order based on its response.
      if (!intent && !sending.current) setIsPaymentClick(false);
    } catch {
      setError('Reader reset not confirmed. Check the terminal.');
    } finally {
      setResetting(false);
    }
  }

  useEffect(() => {
    if (!intent) return;
    let handled = false;
    let active = true;
    const receipts = query(collection(store, 'success_payment'),
      where('id', '==', intent.id), where('status', '==', 'succeeded'));
    const failed = () => {
      if (active) setError('Cannot verify card receipt. Check Daily Revenue and reopen Card Pay.');
    };
    const stop = onSnapshot(receipts, async snapshot => {
      const receipt = snapshot.docs[0];
      if (!receipt || handled) return;
      handled = true;
      try {
        if (order) {
          const result = await acceptReaderReceipt(store, order, intent, receipt.ref);
          // Enrich only after the transaction has finished reading this receipt.
          // The intent index also links the payment if this update is denied.
          if (result !== 'pending' && !receipt.data().posOrder) {
            updateDoc(receipt.ref, { posOrder: order }).catch(e => console.warn(e.code));
          }
          if (!active) return;
          if (result === 'review' || result === 'accepted') setConfirmed(true);
          if (result === 'review') {
            window.alert('Card payment received. Table changed. Cart kept for review. Check Daily Revenue before collecting.');
            return;
          }
          if (result !== 'accepted') return failed();
        } else {
          // Existing, unnumbered tables from before the upgrade.
          if (currentOrder(key) || !canCloseAfterCard(readCart(key), intent.source)) return;
          if (!intent.partial) {
            const date = new Date().toISOString().slice(0, 22).replace(/[T:.]/g, '-');
            const data = { product: '[]', date };
            writeCart(key, doc(store, 'Table', key), data, setDoc, { close: 'Closed' });
            setDoc(doc(store, 'TableIsSent', key + '-isSent'), data).catch(failed);
          }
        }
        setReceived(true);
        setIsPaymentClick(true);
        if (intent.split) {
          localStorage.setItem('splitSubtotalCurrentPrice', intent.paid);
          setIsPaidArray(prev => prev.includes(containerId) ? prev : [...prev, containerId]);
        }
        if (!intent.partial && (!currentOrder(key) || currentOrder(key)?.id === order?.id)) {
          localStorage.removeItem(key + '-isSent_startTime');
          setInputValue('');
          setDiscount('');
          setTips('');
          setExtra(0);
          setProducts([]);
        }
      } catch { failed(); }
    }, failed);
    return () => { active = false; stop(); };
  }, [intent, store, key, order, setReceived, setIsPaymentClick, setDiscount, setTips,
    setExtra, setInputValue, setProducts, setIsPaidArray, containerId]);

  return (
    <div className="mt-2">
      {!items.length && <span>{t('Merchant Does Not Have Available Credit Card Swiper')}</span>}
      {items.map((item, index) => (
        <div key={item.id}>
          <label className="flex">
            <input className="form-check-input" type="radio" name="dataItem"
              style={{ marginRight: '5px' }} value={item.id} translate="no"
              disabled={busy || resetting} checked={selectedId === item.id}
              onChange={() => setSelectedId(item.id)} />
            {t('POS Machine No.')}{split ? index + 1 : items.length - index} {t('--- Added in')} {item.date.split('-').slice(1, 3).join('/')}/{item.date.slice(0, 4)}
          </label>
        </div>
      ))}
      {isPaymentClick && received ? (
        <div className="mt-2 d-flex">
          <img className="mr-2" src={myImage} alt="" width="30" height="30" />
          {t('We have received the payment.')}
        </div>
      ) : (
        <>
          {previousId && !confirmed && <p role="status">{t(retryWarning)}</p>}
          <div className="mt-2 row margin pad">
            <button id="create-payment-button" className="btn btn-primary"
              disabled={!reader || checking || confirmed || busy || resetting} onClick={event => { if (event.detail < 2) makePayment(); }}>
              {t(busy ? 'Processing…' : previousId ? 'Retry Card Payment' : 'Process Payment')}
            </button>
          </div>
          <div className="mt-2 row margin pad">
            <button id="cancel-payment-button" className="btn btn-danger"
              disabled={resetting || (busy && !intent) || (!reader && !intent)} onClick={cancelPayment}>
              {t('Reset POS Machine')}
            </button>
          </div>
          {error && <p role="alert" style={{ color: 'red' }}>{t(error)}</p>}
        </>
      )}
    </div>
  );
}
