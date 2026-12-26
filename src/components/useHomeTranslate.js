import { useEffect, useRef } from "react";

const scriptId = "home-translate-script";

// Keep a single widget when the navbar switches between desktop and mobile.
export default function useHomeTranslate(enabled) {
  const desktop = useRef(null);
  const mobile = useRef(null);

  useEffect(() => {
    if (!enabled) return;

    const host = document.createElement("div");
    host.id = "google_translate_element";
    const wide = window.matchMedia("(min-width: 768px)");
    const place = () => (wide.matches ? desktop : mobile).current.appendChild(host);
    place();
    wide.addEventListener("change", place);

    let initialized = false;
    const init = () => {
      const Translate = window.google?.translate?.TranslateElement;
      if (initialized || !host.isConnected || typeof Translate !== "function") return;
      try {
        new Translate({ includedLanguages: "en,zh-CN", autoDisplay: false }, host.id);
        initialized = true;
      } catch (error) {
        // An optional widget must never trigger the app's reload boundary.
        console.warn("Homepage translation unavailable", error);
      }
    };

    if (typeof window.google?.translate?.TranslateElement === "function") {
      init();
    } else {
      window.eatifyHomeTranslateReady = init;
      if (!document.getElementById(scriptId)) {
        const script = document.createElement("script");
        script.id = scriptId;
        script.src = "https://translate.google.com/translate_a/element.js?cb=eatifyHomeTranslateReady";
        script.onerror = () => script.remove();
        document.body.appendChild(script);
      }
    }

    return () => {
      wide.removeEventListener("change", place);
      host.remove();
      if (window.eatifyHomeTranslateReady === init) {
        // A pending third-party script can still invoke its named callback.
        window.eatifyHomeTranslateReady = () => {};
      }
    };
  }, [enabled]);

  return { desktop, mobile };
}
