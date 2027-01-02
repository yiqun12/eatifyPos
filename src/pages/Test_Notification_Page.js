import { useLanguage } from '../Language';
import React from 'react';
import 'bootstrap/dist/css/bootstrap.min.css';
import { useState, useEffect, useRef } from 'react';
import { doc, updateDoc } from "firebase/firestore";
import { db } from '../firebase/index';
import { useUserContext } from "../context/userContext";

function Test_Notification_Page({ storeID, reviewVar, sortedData }) {
  const { t, isChinese } = useLanguage();
  const { user } = useUserContext();
  const [press, setPress] = useState(null);
  const pending = useRef(new Set());
  const rows = press ? press.rows : sortedData;

  // A Firestore snapshot can insert a new first row between pointerdown and
  // click. Keep the pressed button in place through the synthetic touch click.
  useEffect(() => {
    if (!press) return;
    let timer;
    const release = () => setPress(null);
    const onUp = event => {
      if (event.pointerId !== press.pointerId) return;
      // A drag off the button may end without a click.
      timer = setTimeout(release, 650);
    };
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', release);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('blur', release);
    };
  }, [press]);

  function holdOrder(event, orderId) {
    if (event.button !== 0 || event.isPrimary === false) return;
    setPress({ pointerId: event.pointerId, orderId, rows });
  }

  async function confirmOrder(orderId) {
    setPress(null);
    if (press && press.orderId !== orderId) return;
    // Another register may have confirmed the order during this gesture.
    if (!sortedData.some(order => order.orderId === orderId && order.isConfirm === false)) return;
    if (pending.current.has(orderId)) return;
    pending.current.add(orderId);
    try {
      const ref = doc(db, 'stripe_customers', user.uid, 'TitleLogoNameContent', storeID, 'PendingDineInOrder', orderId);
      await updateDoc(ref, { isConfirm: true });
    } catch (error) {
      console.error('Could not confirm order', orderId, error);
      window.alert(t("Could not confirm order {id}. Please check the order and try again.").replace('{id}', () => orderId));
    } finally {
      pending.current.delete(orderId);
    }
  }

  function confirmButton(orderId) {
    return (
      <button
        type="button"
        className={`mb-1 btn btn-sm btn-primary text-primary-hover${isMobile ? ' w-full' : ''}`}
        onPointerDown={event => holdOrder(event, orderId)}
        onClick={() => confirmOrder(orderId)}
      >
        {t("Confirm")}
      </button>
    );
  }

  function roundToTwoDecimalsTofix(n) {
    return (Math.round(n * 100) / 100).toFixed(2);
  }

  const [width, setWidth] = useState(window.innerWidth);

  function handleWindowSizeChange() {
    console.log(window.innerWidth)
    setWidth(window.innerWidth);
  }
  useEffect(() => {
    window.addEventListener('resize', handleWindowSizeChange);
    return () => {
      window.removeEventListener('resize', handleWindowSizeChange);
    }
  }, []);

  const isMobile = width <= 600;


  return (
    // <div>Hello</div>

    <div >
      <style>
        {`
          /* Webpixels CSS */
          @import url(https://unpkg.com/@webpixels/css@1.1.5/dist/index.css);

          /* Bootstrap Icons */
          @import url("https://cdnjs.cloudflare.com/ajax/libs/bootstrap-icons/1.4.0/font/bootstrap-icons.min.css");
        `}
      </style>


      <div class="">
        <div class="card-header">
          <div className="d-flex justify-content-between align-items-center">
            <h5 class="mb-0">{t("Notification")}&nbsp;<span
              style={{
                display: 'inline-flex', // changed from 'flex' to 'inline-flex'
                alignItems: 'center',
                justifyContent: 'center',
                width: '15px',
                height: '15px',
                backgroundColor: 'blue',
                borderRadius: '50%',
                color: 'white',
                fontSize: '10px',
                verticalAlign: 'middle' // added to vertically center the circle
              }}
            >
              <span className='notranslate'>{reviewVar}</span>
            </span></h5>
          </div>
        </div>

        <div class="table-responsive">

          <table
            className="shop_table my_account_orders"
            style={{
              borderCollapse: "collapse",
              width: "100%",
              borderSpacing: "6px", // added CSS
            }}
          >

            <thead>
              <tr>
                <th style={{ "font-size": "16px" }} scope="col">{t("Order ID")}</th>
                {/* <th style={{ "font-size": "16px" }} scope="col">Name</th> */}
                <th style={{ "font-size": "16px" }} scope="col">{t("Dining Table")}</th>
                {/* <th style={{ "font-size": "16px" }} scope="col">Date</th> */}
                <th style={{ "font-size": "16px" }} scope="col">{t("Time")}</th>
              </tr>
            </thead>
            <tbody>

              {rows.filter(order => order.isConfirm === false).map(order => (
                <React.Fragment key={order.orderId}>

                  <tr className="order" style={{ borderBottom: "1px solid #ddd" }}>
                    <td className="order-number notranslate" data-title="OrderID">
                      {order.orderId.substring(0, 4)}

                    </td>
                    {/* <td className="order-status notranslate" data-title="status" style={{ whiteSpace: "nowrap" }}> {order.Status}</td> */}
                    {/* <td className="order-name notranslate" data-title="name" style={{ whiteSpace: "nowrap" }}>{order.username}</td> */}
                    <td className="order-Table notranslate" data-title="Dining Table" style={{ whiteSpace: "nowrap" }}>
                      {order.table ? order.table : t("no table")}
                    </td>
                    <td className="order-Total notranslate" data-title="Total" style={{ whiteSpace: "nowrap" }}>
                      {order.date}
                    </td>
                    <td className="text-right">
                      {!isMobile && confirmButton(order.orderId)}
                    </td>
                  </tr>

                  <tr style={{ backgroundColor: '#f8f9fa' }}>
                    <td colSpan={8} style={{ padding: "10px" }}>
                      <div className="receipt">
                        <div className='flex'>
                          <span>{t("Order ID:")}</span>

                          <span className='notranslate'>{order.orderId}</span>
                        </div>
                        <div className='flex'>

                          {order.Status === "Delivery" ?
                            <div>
                              <div>{t("Reference Tag: Order Number is")} {order.orderId.substring(0, 2)}</div>
                            </div>
                            : null
                          }
                        </div>

                        {order.items && order.items.map(item => (
                          <div key={item.id}>
                            <p className='notranslate'>
                              {(isChinese && item?.CHI) || item?.name || item?.CHI}

                              {item.attributeSelected && Object.keys(item.attributeSelected).map(attributeKey => (
                                <span>
                                  (
                                  {Array.isArray(item.attributeSelected[attributeKey])
                                    ? item.attributeSelected[attributeKey].join(', ')
                                    : item.attributeSelected[attributeKey]
                                  }
                                  )
                                </span>
                              ))}
                              &nbsp;x {item.quantity} @ ${roundToTwoDecimalsTofix(item.subtotal)} {t("each = $")}{roundToTwoDecimalsTofix(item.itemTotalPrice)}
                            </p>


                          </div>
                        ))}

                        {isMobile && confirmButton(order.orderId)}
                      </div>
                    </td>

                  </tr>
                </React.Fragment>

              ))}


            </tbody>
          </table>
        </div>
        {rows.length <= 0
          ?
          <div class="card-footer border-0 py-5">
            <span class="text-muted text-sm">{t("There is no pending dine in order at this moment.")}</span>
          </div> :
          null

        }
      </div>
    </div >
  );
}

export default Test_Notification_Page;
