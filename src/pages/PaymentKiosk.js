import { useLanguage } from '../Language';
import React from 'react';
import 'bootstrap/dist/css/bootstrap.min.css';
import { useUserContext } from "../context/userContext";
import { useState, useEffect } from 'react';
import firebase from 'firebase/compat/app';
import myImage from '../components/check-mark.png';  // Import the image
import { finishKioskOrder } from '../kioskOrder';
import { db } from '../firebase/index'; // Make sure to import necessary functions
import { format12Oclock, addOneDayAndFormat, convertDateFormat, parseDate, parseDateUTC } from '../comonFunctions';
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCreditCard } from '@fortawesome/free-solid-svg-icons';
import { lookup } from 'zipcode-to-timezone';

const PaymentComponent = ({ openCheckout, storeID, chargeAmount, connected_stripe_account_id, receipt_JSON, selectedTable, service_fee, forceCancel }) => {
    const { t } = useLanguage();
    function getTimeZoneByZip(zipCode) {
        // Use the library to find the timezone ID from the ZIP code
        const timeZoneId = lookup(zipCode);
    
        // Check if the timezone ID is in our timeZones list
        return timeZoneId;
      }
      //console.log("timezone")
      //console.log(getTimeZoneByZip("94133"))//"America/Los_Angeles"
    console.log("hello")
    const [currentHash, setCurrentHash] = useState(window.location.hash ? window.location.hash : "abc");

    const [selectedId, setSelectedId] = useState("");

    useEffect(() => {
        const handleHashChange = () => {
            setCurrentHash(window.location.hash);
        };
        console.log(currentHash)
        window.addEventListener('hashchange', handleHashChange);

        // Cleanup function to remove the event listener when the component unmounts
        return () => {
            window.removeEventListener('hashchange', handleHashChange);
        };
    }, []); // Empty array means this effect runs only on mount and unmount
    useEffect(() => {
        if (selectedId !== "") {
            cancel(selectedId)

        } else {
            console.log("hey")
        }
        console.log(chargeAmount)
    }, [chargeAmount]); // Empty array means this effect runs only on mount and unmount
    //console.log(currentHash)
    // State to store the error message
    const [received, setReceived] = useState(false);

    const [error, setError] = useState(null);

    //setDiscount,setTips,setExtra(null),setExtra,setInputValue 
    // the three variables we keep track of for payment
    var paymentIntentId;
    const { user, user_loading } = useUserContext();

    var simulation_mode;

    async function createPaymentIntent(amount, receipt_JSON) {
        console.log("createPaymentIntent");

        try {
            const createPaymentIntentFunction = firebase.functions().httpsCallable('createPaymentIntent');
            const response = await createPaymentIntentFunction({
                amount: amount,
                connected_stripe_account_id: connected_stripe_account_id,
                receipt_JSON: receipt_JSON,
                storeID: storeID,
                selectedTable: selectedTable,
                uid: user.uid,
                user_email: user.email,
                discount: 0,
                service_fee: service_fee,
                mode: "kiosk"
            });

            console.log("the response was okay");
            return response.data;

        } catch (error) {
            console.error("There was an error with createPaymentIntent:", error.message);
            //setError("There was an error with createPaymentIntent:", error.message);
            throw error; // rethrow to handle it outside of the function or display to user
        }
    }
    //To Do: set Error

    async function processPayment(amount) {
        console.log("processPayment");
        try {
            const processPaymentFunction = firebase.functions().httpsCallable('processPayment');

            const response = await processPaymentFunction({
                reader_id: selectedId,
                payment_intent_id: paymentIntentId,
                connected_stripe_account_id: connected_stripe_account_id,
                amount: amount//tipping base on this amount
            });

            console.log("the response was okay");
            return response.data;
        } catch (error) {
            //setError("There was an error with processPayment:", error.message);
            console.error("There was an error with processPayment:", error.message);
            throw error; // rethrow to handle it outside of the function or display to user
        }
    }



    async function cancel(readerId) {
        console.log("cancel");
        try {
            const cancelActionFunction = firebase.functions().httpsCallable('cancelAction');

            const response = await cancelActionFunction({
                reader_id: readerId,
                connected_stripe_account_id: connected_stripe_account_id,
                storeID: storeID
            });

            console.log("the response was okay");
            return response.data;

        } catch (error) {
            // setError("There was an error with cancel:", error.message);
            // console.error("There was an error with cancel:", error.message);
            throw error; // rethrow to handle it outside of the function or display to user
        }
    }

    const [payment, setPayment] = useState(null);
    const [retry, setRetry] = useState(0);
    const [syncFailed, setSyncFailed] = useState(false);
    async function makePayment() {
        const createPaymentButton = document.getElementById("create-payment-button");
        const originalButtonText = createPaymentButton.textContent || createPaymentButton.innerText; // Store the original button text
        createPaymentButton.textContent = "Awaiting for Process. Do not close window."; // Change button text
        createPaymentButton.className = "loading";
        createPaymentButton.disabled = true;
        console.log("chargeamount")
        console.log(chargeAmount)

        try {
            let amount = Math.round(chargeAmount * 100);
            const paymentIntent = await createPaymentIntent(amount, receipt_JSON);
            console.log("payment intent: ", paymentIntent);
            paymentIntentId = paymentIntent["id"];
            //const reader = await processPayment(amount);
            const reader = await processPayment(amount);
            console.log("payment processed at reader: ", reader);

            if (simulation_mode == true) {
                // const simulatedPayment = await simulatePayment();
                // console.log("simulated payment at: ", simulatedPayment);
            }
            console.log("intents" + paymentIntentId);
            setPayment({
                intent: paymentIntentId, uid: user.uid, store: storeID, currentHash,
                receipt_JSON, selectedTable, chargeAmount, service_fee
            });

        } catch (error) {
            console.error("Error in makePayment: ", error.message);
            //setError("Error in makePayment: ", error.message);

        } finally {
            createPaymentButton.className = "btn btn-primary";
            createPaymentButton.disabled = false;
            createPaymentButton.textContent = originalButtonText; // Reset button text
        }
    }


    useEffect(() => {
        console.log(currentHash?.slice(1));
        firebase
            .firestore()
            .collection('stripe_customers')
            .doc(user?.uid)
            .collection('TitleLogoNameContent')
            .doc(storeID)
            .collection('kiosk')
            .doc(currentHash?.slice(1))
            .get()
            .then((snapshot) => {
                if (snapshot.exists) {
                    const data = snapshot.data(); // Get the document data
                    const readId = data.readerId; // Assuming 'readId' is the field you want

                    // Now you can use the readId for something, like setting state
                    setSelectedId(readId); // As an example, if you want to set it as selectedId
                    // console.log(readId); // Log the readId or do something with it
                    cancelPayment(readId)
                } else {
                    console.log("No such document!");
                }
            })
            .catch(error => {
                console.error("Error getting document:", error);
            });

        // Since there's no subscription, no need to return a cleanup function here
    }, [currentHash, openCheckout]); // Include dependencies here


    useEffect(() => {
        if (!payment || payment.uid !== user?.uid || payment.store !== storeID) return;
        let active = true;
        let saving = false;
        setSyncFailed(false);
        const failed = error => {
            console.error('Could not sync kiosk order', error);
            if (active) setSyncFailed(true);
        };
        const unsubscribe = firebase.firestore()
            .collection('stripe_customers').doc(payment.uid)
            .collection('TitleLogoNameContent').doc(payment.store)
            .collection('success_payment')
            .where('id', '==', payment.intent)
            .where('status', '==', 'succeeded')
            .onSnapshot({ includeMetadataChanges: true }, async snapshot => {
                if (!active || saving || snapshot.empty) return;
                setReceived(true);
                // Wait for server confirmation on reconnect. Never submit another charge.
                if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
                saving = true;
                const orderId = snapshot.docs[0].id;
                try {
                    const date = new Date().toISOString().slice(0, 22).replace(/[T:.]/g, '-');
                    const zip = JSON.parse(sessionStorage.getItem('TitleLogoNameContent')).ZipCode;
                    await finishKioskOrder(db, payment.uid, payment.store, orderId, {
                        date, localDate: parseDateUTC(date, getTimeZoneByZip(zip)),
                        items: JSON.parse(payment.receipt_JSON), table: payment.selectedTable,
                        amount: payment.chargeAmount, serviceFee: payment.service_fee
                    });
                    if (!active) return;
                    sessionStorage.removeItem(payment.store);
                    window.location.href = '/store?store=' + payment.store + '&order=' + orderId + '&modal=true' + payment.currentHash;
                } catch (error) {
                    saving = false;
                    failed(error);
                }
            }, failed);
        return () => { active = false; unsubscribe(); };
    }, [payment, user?.uid, storeID, retry]);


    async function cancelPayment(readerId) {
        console.log("cancel")
        try {
            const reader = await cancel(readerId);
            console.log("canceled payment at: ", reader);
        } catch (error) {
            console.log()
            // setError("Error in Reset Terminal. ", error.message);
            console.error("Error in Reset Terminal. ", error);
        } finally {

        }
    }


    return (
        <>

            {syncFailed ? (
                <button type="button" className="btn btn-warning" onClick={() => setRetry(n => n + 1)}>
                    {t("Retry order sync (no new charge)")}
                </button>
            ) : (received) ?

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
                        {t("We have received the payment.")} {t("Syncing order…")}</div>
                </div> :
                <div>
                    <button
                        id="create-payment-button"
                        onClick={makePayment}
                        name="pay"
                        class="text-white bg-blue-500 hover:bg-blue-600 focus:outline-none focus:ring-4 focus:ring-blue-300 font-medium px-5 py-2.5 text-center mr-2 mb-2"
                        style={{ "borderRadius": "0.2rem", width: "100%" }}
                    >
                        <div> &nbsp;{t("Pay by Kiosk")}
                        </div>
                    </button>
                </div>
            }
            {error && <p style={{ color: 'red' }}>{t("Ask the staff for help if you cannot pay by credit card reader:")} {error}</p>}

        </>
    );
}

export default PaymentComponent;