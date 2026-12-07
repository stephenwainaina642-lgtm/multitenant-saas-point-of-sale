import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { installPaperPrinting } from "./paperSize";
import { installDesktopSiteHint } from "./desktopSiteHint";
import "./index.css";
import App from "./App.tsx";
import AuthGate from "./AuthGate";
import PlatformAdmin from "./PlatformAdmin";
import { LegalPage } from "./legal";
import StaffInvite, { staffTokenFromHash } from "./StaffInvite";
import AppToaster from "./AppToaster";
import "./receipt-premium.css";
import "./premium.css";
import "./glass.css";
import "./mobile.css"; // last, so the phone layout wins over the desktop styles

installDesktopSiteHint();

const DEMO = import.meta.env.VITE_DEMO_MODE === "true";

/** Shown only on the separate demo deployment (VITE_DEMO_MODE=true), so nobody mistakes it for live data. */
function DemoBanner() {
  return (
    <div role="note" style={{ position: "fixed", right: 12, bottom: 12, zIndex: 9999, background: "#fff7e0", color: "#6b4a00", border: "1px solid #e8c766", borderRadius: 8, padding: "6px 12px", fontSize: 13, boxShadow: "0 2px 8px rgba(0,0,0,.12)", pointerEvents: "none" }}>
      DEMO — sample data only. M-Pesa and KRA eTIMS are not connected.
    </div>
  );
}

// The platform owner's screen lives at /#platform; it is not linked from anywhere in the normal app.
function Root() {
  const [staffToken] = useState(staffTokenFromHash);
  // On a phone the owner's screen is the NexaLink app, so /#platform hands over to it.
  const toPhone = window.location.hash.startsWith("#platform") && window.matchMedia?.("(pointer: coarse)").matches === true && Math.min(window.screen.width, window.screen.height) < 700;
  useEffect(() => { if (toPhone) window.location.replace("/admin.html"); }, [toPhone]);
  // Typing /#platform (or opening a staff link) in a tab that is already open only changes the hash; reload so the right screen shows.
  useEffect(() => {
    const shown = window.location.hash.startsWith("#platform");
    const legalShown = /^#(terms|privacy)$/.test(window.location.hash);
    const onHash = () => {
      const now = window.location.hash;
      if (now.startsWith("#platform") !== shown || /^#(terms|privacy)$/.test(now) !== legalShown || /^#staff=/.test(now)) window.location.reload();
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  if (toPhone) return null;
  return (
    <>
      {window.location.hash === "#terms" ? <LegalPage kind="terms" /> : window.location.hash === "#privacy" ? <LegalPage kind="privacy" /> : window.location.hash.startsWith("#platform") ? <PlatformAdmin /> : staffToken ? <StaffInvite token={staffToken} /> : <BusinessApp />}
      <AppToaster />
    </>
  );
}

function BusinessApp() {
  const [authenticated, setAuthenticated] = useState(
    () =>
      Boolean(
        sessionStorage.getItem("pos_token") &&
        sessionStorage.getItem("pos_business_id")
      )
  );

  return (
    <>
      {authenticated ? <App /> : <AuthGate onAuthenticated={() => setAuthenticated(true)} />}
      {DEMO && <DemoBanner />}
    </>
  );
}

installPaperPrinting();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>
);

// Lets the till open with no internet (production only, so local development never serves stale files).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch(() => undefined); });
}
