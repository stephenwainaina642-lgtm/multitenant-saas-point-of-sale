import { useState } from "react";
import { getPaper, setPaper, type Paper } from "./paperSize";

/** Which paper this device's receipt printer uses. Saved on this device only. */
export default function PaperPanel() {
  const [paper, setValue] = useState<Paper>(getPaper());
  return (
    <section className="settings-section">
      <div className="settings-section-heading">
        <div>
          <h3>Receipt paper on this device</h3>
          <p>Choose the paper in the printer connected to this computer or phone. Receipts then print at that width. Quotations and invoices stay on a normal page.</p>
        </div>
      </div>
      <label className="inventory-field" style={{ maxWidth: 360 }}>
        Paper
        <select value={paper} onChange={(e) => { const v = e.target.value as Paper; setPaper(v); setValue(v); }}>
          <option value="a4">Normal page (A4)</option>
          <option value="80">Thermal roll, 80 mm</option>
          <option value="58">Thermal roll, 58 mm</option>
        </select>
      </label>
    </section>
  );
}
