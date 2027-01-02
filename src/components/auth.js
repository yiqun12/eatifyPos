import { useLanguage } from '../Language';
import React, { useState, useEffect } from "react";
import { useUserContext } from "../context/userContext";
import Signin from "./signin";
import Signup from "./signup";
import { useMyHook } from '../pages/myHook';

const Auth = () => {
  const { t } = useLanguage();
  /**listen to localtsorage */
  const { id, saveId } = useMyHook(null);
  useEffect(() => {
    //console.log('Component B - ID changed:', id);
  }, [id]);

  const [index, setIndex] = useState(false);
  const toggleIndex = () => {
    setIndex((prevState) => !prevState);
  };

  const { signInWithGoogle, } = useUserContext();


  return (
    <div className="container">
      {!index ? <Signin /> : <Signup />}
      <button onClick={signInWithGoogle}> {t("Continue with Google")} </button>
      <p onClick={toggleIndex}>
        {!index ? t("New user") +"? " + t("Click here") : t("Already have an account") + "?"}
      </p>
    </div>
  );
};

export default Auth;
