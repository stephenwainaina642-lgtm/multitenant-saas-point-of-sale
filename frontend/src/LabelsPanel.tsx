import JsBarcode from "jsbarcode";
import { Printer, Tags } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiRequest } from "./api/client";
import { money } from "./money";
import { useNotify } from "./useNotify";

type P = { id: string; name: string; sku: string | null; barcode: string | null; sellingPrice: number | string; unitOfMeasure?: string };

const SIZES = {
  a4: { label: "A4 sheet, 3 across (70 × 37 mm)", w: 70, h: 37, cols: 3, page: "A4", name: 9, price: 15, bar: 14 },
  roll58: { label: "Roll 58 × 30 mm", w: 58, h: 30, cols: 1, page: "58mm 30mm", name: 8, price: 13, bar: 10 },
  roll40: { label: "Roll 40 × 25 mm", w: 40, h: 25, cols: 1, page: "40mm 25mm", name: 6.5, price: 11, bar: 8 },
} as const;
type SizeKey = keyof typeof SIZES;

/** A scannable barcode as a vector picture, so it stays sharp at any print size. */
function Bars({ code, heightMm }: { code: string; heightMm: number }) {
  const ref = useRef<SVGSVGElement | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    const common = { displayValue: true, fontSize: 11, margin: 0, height: heightMm * 3.2, width: 2, textMargin: 1 };
    try { JsBarcode(ref.current, code, { ...common, format: /^\d{13}$/.test(code) ? "EAN13" : "CODE128" }); }
    catch { try { JsBarcode(ref.current, code, { ...common, format: "CODE128" }); } catch { /* unprintable code: left blank */ } }
  }, [code, heightMm]);
  return <svg ref={ref} style={{ width: "100%", maxHeight: `${heightMm + 4}mm` }} preserveAspectRatio="xMidYMid meet" />;
}

function Label({ p, size }: { p: P; size: (typeof SIZES)[SizeKey] }) {
  const code = p.barcode || p.sku || "";
  return (
    <div className="nx-label" style={{ width: `${size.w}mm`, height: `${size.h}mm` }}>
      <div className="nx-label-name" style={{ fontSize: `${size.name}pt` }}>{p.name}</div>
      <div className="nx-label-price" style={{ fontSize: `${size.price}pt` }}>{money(Number(p.sellingPrice))}{p.unitOfMeasure && p.unitOfMeasure !== "pcs" ? <small> / {p.unitOfMeasure}</small> : null}</div>
      {code && <div className="nx-label-bars"><Bars code={code} heightMm={size.bar} /></div>}
    </div>
  );
}

const PRINT_CSS = `
.nx-label { box-sizing: border-box; padding: 1.6mm 2mm; display: flex; flex-direction: column; justify-content: space-between; overflow: hidden; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; break-inside: avoid; }
.nx-label-name { font-weight: 700; line-height: 1.15; max-height: 2.4em; overflow: hidden; }
.nx-label-price { font-weight: 800; line-height: 1.1; }
.nx-label-price small { font-size: .55em; font-weight: 600; }
.nx-label-bars { min-height: 0; display: flex; justify-content: center; }
#nx-label-print { display: none; }
@media print {
  body > *:not(#nx-label-print) { display: none !important; }
  #nx-label-print { display: block !important; }
}`;

export default function LabelsPanel({ products, onChanged }: { products: P[]; onChanged: () => void }) {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [noCodeOnly, setNoCodeOnly] = useState(false);
  const [copies, setCopies] = useState<Record<string, number>>({});
  const [size, setSize] = useState<SizeKey>("a4");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);

  const shown = useMemo(() => {
    const q = search.toLowerCase().trim();
    return products.filter((p) => (!noCodeOnly || !p.barcode) && (!q || `${p.name} ${p.sku ?? ""} ${p.barcode ?? ""}`.toLowerCase().includes(q))).slice(0, 300);
  }, [products, search, noCodeOnly]);
  const chosen = products.filter((p) => (copies[p.id] ?? 0) > 0);
  const total = chosen.reduce((n, p) => n + (copies[p.id] ?? 0), 0);
  const missing = chosen.filter((p) => !p.barcode);
  const s = SIZES[size];

  const labels = useMemo(() => chosen.flatMap((p) => Array.from({ length: Math.min(copies[p.id] ?? 0, 200) }, (_, i) => ({ p, key: `${p.id}-${i}` }))), [chosen, copies]);

  function setCopy(id: string, n: number) { setCopies((c) => ({ ...c, [id]: Math.max(0, Math.min(200, Math.floor(n) || 0)) })); }

  async function assign() {
    setBusy(true); setError(""); setMessage("");
    try {
      const r = await apiRequest<{ assigned: { id: string; barcode: string }[] }>("/products/assign-barcodes", { method: "POST", token, businessId, body: { ids: missing.map((p) => p.id) } } as never);
      setMessage(`${r.data?.assigned.length ?? 0} item${r.data?.assigned.length === 1 ? "" : "s"} given a barcode.`);
      onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not give barcodes."); } finally { setBusy(false); }
  }

  if (!open) {
    return (
      <article className="panel" style={{ padding: "14px 24px" }}>
        <button type="button" className="button-secondary" onClick={() => setOpen(true)}><Tags size={16} aria-hidden="true" /> Print price labels &amp; barcodes</button>
      </article>
    );
  }

  return (
    <article className="panel" style={{ padding: 24, display: "grid", gap: 14 }}>
      <style>{PRINT_CSS}{`@media print { @page { size: ${s.page}; margin: 0; } #nx-label-print { display: grid !important; grid-template-columns: repeat(${s.cols}, ${s.w}mm); }${s.cols === 1 ? " .nx-label { page-break-after: always; }" : ""} }`}</style>
      <div className="panel-heading">
        <div><h2>Price labels &amp; barcodes</h2><p>Pick items and how many labels each, then print. Items with no barcode can be given one first.</p></div>
        <button type="button" className="button-secondary" onClick={() => setOpen(false)}>Close</button>
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search items" aria-label="Search items" style={{ flex: "1 1 180px", minWidth: 0 }} />
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}><input type="checkbox" checked={noCodeOnly} onChange={(e) => setNoCodeOnly(e.target.checked)} /> No barcode only</label>
        <button type="button" className="button-secondary" onClick={() => setCopies((c) => ({ ...c, ...Object.fromEntries(shown.map((p) => [p.id, c[p.id] || 1])) }))}>Select these</button>
        <button type="button" className="button-secondary" onClick={() => setCopies({})}>Clear</button>
      </div>

      <div className="table-scroll" style={{ maxHeight: 320, overflow: "auto" }}><table>
        <thead><tr><th>Item</th><th>Price</th><th>Barcode</th><th>Labels</th></tr></thead>
        <tbody>{shown.length === 0 ? <tr><td colSpan={4} className="empty-row">No items match.</td></tr> : shown.map((p) => (
          <tr key={p.id}>
            <td>{p.name}</td><td>{money(Number(p.sellingPrice))}</td>
            <td>{p.barcode ?? <span style={{ color: "#b54708" }}>none</span>}</td>
            <td><input type="number" min={0} max={200} inputMode="numeric" value={copies[p.id] ?? 0} onChange={(e) => setCopy(p.id, Number(e.target.value))} aria-label={`Labels for ${p.name}`} style={{ width: 72 }} /></td>
          </tr>))}</tbody>
      </table></div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <select value={size} onChange={(e) => setSize(e.target.value as SizeKey)} aria-label="Label size">
          {(Object.keys(SIZES) as SizeKey[]).map((k) => <option key={k} value={k}>{SIZES[k].label}</option>)}
        </select>
        {missing.length > 0 && <button type="button" className="button-secondary" disabled={busy} onClick={() => void assign()}>{busy ? "Working..." : `Give ${missing.length} selected item${missing.length > 1 ? "s" : ""} a barcode`}</button>}
        <button type="button" className="button-primary" disabled={total === 0} onClick={() => window.print()}><Printer size={16} aria-hidden="true" /> Print {total} label{total === 1 ? "" : "s"}</button>
      </div>
      {missing.length > 0 && <p className="inventory-muted" style={{ margin: 0 }}>{missing.length} selected item{missing.length > 1 ? "s have" : " has"} no barcode, so {missing.length > 1 ? "their labels" : "its label"} would print with the price only (or the SKU if there is one).</p>}

      {labels.length > 0 && (<>
        <strong style={{ fontSize: 13 }}>Preview{labels.length > 12 ? " (first 12)" : ""}</strong>
        <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, ${s.w}mm)`, gap: 8, background: "#f4f6f4", padding: 10, borderRadius: 10, overflow: "auto" }}>
          {labels.slice(0, 12).map((l) => <div key={l.key} style={{ boxShadow: "0 0 0 1px #cfd8d2" }}><Label p={l.p} size={s} /></div>)}
        </div>
      </>)}

      {createPortal(<div id="nx-label-print" aria-hidden="true">{labels.map((l) => <Label key={l.key} p={l.p} size={s} />)}</div>, document.body)}
    </article>
  );
}
