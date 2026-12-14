import { useEffect, useRef, useState } from "react";
import { clearReceiptLogo, getReceiptLogo, saveReceiptLogo } from "./receiptLogo";

/** Pick a logo to print at the top of receipts and invoices on this device. */
export default function ReceiptLogoPanel() {
  const [logo, setLogo] = useState<string | null>(() => getReceiptLogo());
  const [error, setError] = useState("");
  const pick = useRef<HTMLInputElement>(null);
  useEffect(() => { const f = () => setLogo(getReceiptLogo()); window.addEventListener("receipt-logo", f); return () => window.removeEventListener("receipt-logo", f); }, []);

  async function onFile(file?: File) {
    if (!file) return;
    setError("");
    try { await saveReceiptLogo(file); } catch (e) { setError(e instanceof Error ? e.message : "The logo could not be saved."); }
    if (pick.current) pick.current.value = "";
  }

  return (
    <section className="settings-section">
      <div className="settings-section-heading">
        <div>
          <h3>Receipt logo</h3>
          <p>Printed at the top of receipts and invoices. It is saved on this device only, so add it on each till that prints. A simple dark logo on a white background prints best on thermal paper.</p>
        </div>
      </div>
      <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
        {logo ? <img src={logo} alt="Current receipt logo" style={{ maxWidth: 200, maxHeight: 90, border: "1px solid #cfd9d3", borderRadius: 8, padding: 6, background: "#fff" }} /> : <span style={{ color: "#52645a" }}>No logo set. Receipts show the business name only.</span>}
        <input ref={pick} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => void onFile(e.target.files?.[0])} />
        <button type="button" className="button-secondary" onClick={() => pick.current?.click()}>{logo ? "Change logo" : "Choose logo"}</button>
        {logo && <button type="button" className="button-secondary" onClick={clearReceiptLogo}>Remove logo</button>}
      </div>
      {error && <p role="alert" style={{ color: "#b3261e", margin: "8px 0 0" }}>{error}</p>}
    </section>
  );
}
