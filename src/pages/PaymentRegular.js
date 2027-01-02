import { useLanguage } from '../Language';
import { paymentAllowed, canCloseAfterCard } from "../paymentGuard";
import { currentOrder, linkIntent } from "../serviceOrders";
import { writeCart, readCart } from "../cartRevision";
import React from 'react';
import 'bootstrap/dist/css/bootstrap.min.css';
import { useUserContext } from "../context/userContext";
import { useState, useEffect } from 'react';
import firebase from 'firebase/compat/app';
import myImage from '../components/check-mark.png';  // Import the image
import { collection, doc, setDoc, updateDoc,query, where, onSnapshot} from "firebase/firestore";
import { db } from '../firebase/index';

const PaymentComponent = ({ expectedCart, setDiscount, setTips, setExtra, setInputValue, setProducts, setIsPaymentClick, isPaymentClick, received, setReceived, selectedTable, storeID, chargeAmount, connected_stripe_account_id, discount, service_fee, totalPrice }) => {
  const { t } = useLanguage();
  // State to store the error message
  const [error, setError] = useState(null);

  //setDiscount,setTips,setExtra(null),setExtra,setInputValue 
  // the three variables we keep track of for payment
  var paymentIntentId;
  const { user, user_loading } = useUserContext();

  var simulation_mode;

  async function createPaymentIntent(amount, receipt_JSON, order) {
    console.log("createPaymentIntent");

    try {
      const createPaymentIntentFunction = firebase.functions().httpsCallable('createPaymentIntent');
      const response = await createPaymentIntentFunction({
        amount: amount,
        connected_stripe_account_id: connected_stripe_account_id,
        receipt_JSON: receipt_JSON,
        ...(order && { posOrder: order }),
        storeID: storeID,
        selectedTable: selectedTable,
        uid: user.uid,
        user_email: user.email,
        discount: discount,
        service_fee: service_fee,
      });

      console.log("the response was okay");
      return response.data;

    } catch (error) {
      console.error("There was an error with createPaymentIntent:", error.message);
      setError("There was an error with createPaymentIntent:", error.message);
      throw error; // rethrow to handle it outside of the function or display to user
    }
  }
  //To Do: set Error

  async function processPayment(amount) {
    console.log("processPayment");

    try {
      const processPaymentFunction = firebase.functions().httpsCallable('processPayment');

      const response = await processPaymentFunction({
        reader_id: items.find(item => item.id === selectedId).readerId,
        payment_intent_id: paymentIntentId,
        connected_stripe_account_id: connected_stripe_account_id,
        amount: amount
      });

      console.log("the response was okay");
      return response.data;
    } catch (error) {
      setError("There was an error with processPayment:", error.message);
      console.error("There was an error with processPayment:", error.message);
      throw error; // rethrow to handle it outside of the function or display to user
    }
  }



  async function cancel() {
    console.log("cancel");
    setIsPaymentClick(false)
    try {
      const cancelActionFunction = firebase.functions().httpsCallable('cancelAction');

      const response = await cancelActionFunction({
        reader_id: items.find(item => item.id === selectedId).readerId,
        connected_stripe_account_id: connected_stripe_account_id,
        storeID:storeID
      });

      console.log("the response was okay");
      return response.data;

    } catch (error) {
      setError("There was an error with cancel:", error.message);
      console.error("There was an error with cancel:", error.message);
      throw error; // rethrow to handle it outside of the function or display to user
    }
  }

  const [intent, setIntent] = useState(null)
  async function makePayment() {
    const key = storeID + "-" + selectedTable;
    const source = readCart(key);
    if (!paymentAllowed(storeID, source, expectedCart)) return;
    const createPaymentButton = document.getElementById("create-payment-button");
    const originalButtonText = createPaymentButton.textContent || createPaymentButton.innerText; // Store the original button text
    createPaymentButton.textContent = "Awaiting for Process. Do not close window."; // Change button text
    createPaymentButton.className = "loading";
    createPaymentButton.disabled = true;
    setIsPaymentClick(true);
    console.log(readCart(storeID + "-" + selectedTable) !== null ? readCart(storeID + "-" + selectedTable) : "[]");

    try {
      let amount = Math.round(chargeAmount * 100);
      const order = currentOrder(storeID + "-" + selectedTable);
      const paymentIntent = await createPaymentIntent(amount, source, order);
      console.log("payment intent: ", paymentIntent);
      paymentIntentId = paymentIntent["id"];
      linkIntent(doc(db, "stripe_customers", user.uid, "TitleLogoNameContent", storeID), order, paymentIntentId);
      //const reader = await processPayment(amount);
      if (!paymentAllowed(storeID, readCart(key), source)) {
        setIsPaymentClick(false);
        return;
      }
      const reader = await processPayment(totalPrice);
      console.log("payment processed at reader: ", reader);

      if (simulation_mode == true) {
        // const simulatedPayment = await simulatePayment();
        // console.log("simulated payment at: ", simulatedPayment);
      }
      console.log("intents" + paymentIntentId);
      setIntent({ id: paymentIntentId, order, source });

    } catch (error) {
      console.error("Error in makePayment: ", error.message);
      setError("Error in makePayment: ", error.message);

    } finally {
      createPaymentButton.className = "btn btn-primary";
      createPaymentButton.disabled = false;
      createPaymentButton.textContent = originalButtonText; // Reset button text
    }
  }




  async function cancelPayment() {
    const cancelPaymentButton = document.getElementById("cancel-payment-button");
    cancelPaymentButton.className = "loading";
    cancelPaymentButton.disabled = true;
    try {
      const reader = await cancel();
      console.log("canceled payment at: ", reader);
    } catch (error) {
      setError("Error in cancelPayment: ", error.message);

      console.error("Error in cancelPayment: ", error.message);
    } finally {
      cancelPaymentButton.className = "btn btn-danger";
      cancelPaymentButton.disabled = false;
    }
  }


  const [items, setItems] = useState([])

  useEffect(() => {
    let unsubscribe = () => {};
    const fetchTerminals = async () => {
      try {
        // Correct reference to the collection
        const colRef = collection(db, "stripe_customers", user.uid, "TitleLogoNameContent", storeID, "terminals");
  
        // Listening to real-time updates
        unsubscribe = onSnapshot(colRef, (snapshot) => {
          const terminalsData = snapshot.docs.map(doc => ({
            ...doc.data(),
            id: doc.id,
          }));
          terminalsData.sort((a, b) => b.date.localeCompare(a.date));
          setItems(terminalsData);
          console.log(terminalsData);
          if (terminalsData.length > 0) {
            setSelectedId(terminalsData[0].id);
          }
        }, (error) => {
          console.error('Error fetching terminals:', error);
        });
  
        // Returning the unsubscribe function will ensure that the subscription is canceled when the component unmounts
      } catch (error) {
        console.error('Error setting up terminals listener:', error);
      }
    };
  
    fetchTerminals();
    return () => unsubscribe();
  }, []); // Make sure to include all variables used in the useEffect in the dependency array

  useEffect(() => {
    // Construct the query
    const paymentsRef = doc(db, "stripe_customers", user.uid, "TitleLogoNameContent", storeID);
    if (!intent?.id) return;
    let handled = false;
    const successPaymentsQuery = query(
      collection(paymentsRef, "success_payment"),
      where("id", "==", intent.id),
      where("status", "==", "succeeded")
    );
  
    // Listen for real-time updates
    const unsubscribe = onSnapshot(successPaymentsQuery, { includeMetadataChanges: true }, (snapshot) => {
      if (handled) return;
      const paymentData = snapshot.docs.map(doc => doc.data());
      if (paymentData.length) {
        handled = true;
        const order = intent.order;
        if (order) {
          updateDoc(snapshot.docs[0].ref, { posOrder: order }).catch(e => console.warn(e.code));
          if (currentOrder(storeID + "-" + selectedTable)?.id !== order.id) return;
        }
      }
  
      console.log("Payment update received: ", paymentData);
      if (paymentData.length > 0) {
        // Actions if payments are found
        console.log("Payments are successful and received.");
        setReceived(true);
        if (!canCloseAfterCard(readCart(storeID + "-" + selectedTable), intent.source)) return;
        setInputValue("");
        setDiscount("");
        setTips("");
        setExtra(0);
        setProducts([]);
        // Resetting or setting additional state related to the table information
        SetTableInfo(`${storeID}-${selectedTable}`, "[]", { close: 'Closed' });
        SetTableIsSent(`${storeID}-${selectedTable}-isSent`, "[]");
        localStorage.removeItem(`${storeID}-${selectedTable}-isSent_startTime`); // Clear start time
      } else {
        // Actions if no payments are found
        console.log("No successful payments found.");
        setReceived(false);
      }
    });
  
    return () => unsubscribe();
  }, [intent]); // Ensure dependencies are correctly listed
  
  
  const SetTableIsSent = async (table_name, product) => {
    try {
      if (localStorage.getItem(table_name) === product) {
        return
      }

      const dateTime = new Date().toISOString();
      const date = dateTime.slice(0, 10) + '-' + dateTime.slice(11, 13) + '-' + dateTime.slice(14, 16) + '-' + dateTime.slice(17, 19) + '-' + dateTime.slice(20, 22);
      const docData = { product: product, date: date };
      const docRef = doc(db, "stripe_customers", user.uid, "TitleLogoNameContent", storeID, "TableIsSent", table_name);
      await setDoc(docRef, docData);

    } catch (error) {
      console.error("Error adding document: ", error);
    }
  };

  const SetTableInfo = async (table_name, product, action) => {
    try {
      const dateTime = new Date().toISOString();
      const date = dateTime.slice(0, 10) + '-' + dateTime.slice(11, 13) + '-' + dateTime.slice(14, 16) + '-' + dateTime.slice(17, 19) + '-' + dateTime.slice(20, 22);
      const docData = { product: product, date: date };
      const docRef = doc(db, "stripe_customers", user.uid, "TitleLogoNameContent", storeID, "Table", table_name);
      await writeCart(table_name, docRef, docData, setDoc, action);

    } catch (error) {
      console.error("Error adding document: ", error);
    }
  };
  const [selectedId, setSelectedId] = useState("");

  // Function to format date string into human-readable format
  const formatDate = (dateString) => {
    const dateParts = dateString.split('-');
    const formattedDate = `${dateParts[1]}/${dateParts[2]}/${dateParts[0]}`;
    return formattedDate;
  };

  return (
    <div className="">
      <div className="">
        <div >
          {items?.length === 0 ?
            <span>{t("Merchant Does Not Have Available Credit Card Swiper")}</span>
            :
            <div>
              <div>
                <label className="text-gray-700 mt-1" htmlFor="storeName">
                </label>
                {items?.map((item, index) => (
                  <div key={item.id}>
                    <label className='flex'>
                      <input
                        className='form-check-input'
                        type="checkbox"
                        name="dataItem"
                        style={{ marginRight: "5px" }}
                        value={item.id}
                        checked={selectedId === item.id}
                        translate="no"
                        onChange={() => setSelectedId(item.id)}
                      />
                      {t("POS Machine No.")}{items.length - index} {t("--- Added in")} {formatDate(item.date)}
                    </label>
                  </div>
                ))}
              </div>


              {(isPaymentClick && received) ?

                <div>


                  <div className='mt-2' style={{ display: 'flex' }}>

                    <img className='mr-2'
                      src={myImage}  // Use the imported image here
                      alt="Description"
                      style={{
                        width: '30px',
                        height: '30px',
                      }}
                    />
                    {t("We have received the payment.")}</div>
                </div> : <div>

                  <div class="mt-2 row margin pad">
                    <button id="create-payment-button" className="btn btn-primary" onClick={makePayment}>
                      {t("Process Payment")}
                    </button>
                  </div>
                  <div class="mt-2 row margin pad">
                    <button id="cancel-payment-button" className="btn btn-danger" onClick={cancelPayment}>
                      {t("Reset POS Machine")}
                    </button>
                  </div>
                </div>


              }
              {error && <p style={{ color: 'red' }}>{t("Read this carefully and retry:")} {error}</p>}
            </div>
          }
        </div>
      </div>
    </div>
  );
}

export default PaymentComponent;