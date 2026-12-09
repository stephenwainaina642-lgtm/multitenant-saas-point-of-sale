import { useEffect, useMemo, useRef, useState } from "react";
import JsBarcode from "jsbarcode";
import { apiRequest } from "./api/client";
import { amount } from "./money";
import { useNotify } from "./useNotify";
import "./LabelsWorkspace.css";

type Product = { id: string; name: string; sku?: string | null; barcode: string | null; sellingPrice: number | string; unitOfMeasure?: string; isActive?: boolean };
type Size = "small" | "medium" | "large";
const SIZES: Record<Size, { label: string; note: string }> = {
  small: { label: "Small shelf tag", note: "50 × 30 mm" },
  medium: { label: "Medium label", note: "60 × 40 mm" },
  large: { label: "Large sheet", note: "A4, 3 across" },
};

/** The code printed on a label: the barcode, or the SKU when the product has none. */
const codeOf = (p: Product) => (p.barcode || p.sku || "").trim();

function Bars({ code }: { code: string }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (!ref.current || !code) return;
    const ean = /^\d{13}$/.test(code);
    try {
      JsBarcode(ref.current, code, { format: ean ? "EAN13" : "CODE128", displayValue: true, fontSize: 12, margin: 0, height: 34, width: ean ? 1.5 : 1.3, textMargin: 1 });
    } catch {
      try { JsBarcode(ref.current, code, { format: "CODE128", displayValue: true, fontSize: 12, margin: 0, height: 34, width: 1.3 }); } catch { /* unreadable code: leave blank */ }
    }
    // Keep the drawing's proportions so the printed digits are never squeezed or cut off.
    const svg = ref.current, w = svg.getAttribute("width"), h = svg.getAttribute("height");
    if (w && h) { svg.setAttribute("viewBox", `0 0 ${parseFloat(w)} ${parseFloat(h)}`); svg.removeAttribute("width"); svg.removeAttribute("height"); svg.setAttribute("preserveAspectRatio", "xMidYMid meet"); }
  }, [code]);
  return <svg ref={ref} className="lbl-bars" />;
}

/** Print shelf price tags and product labels with barcodes. Part of the Supermarket pack. */
export default function LabelsWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useNotify(error, "");
  const [search, setSearch] = useState("");
  const [copies, setCopies] = useState<Record<string, number>>({});
  const [size, setSize] = useState<Size>("small");
  const [showPrice, setShowPrice] = useState(true);

  useEffect(() => {
    apiRequest<Product[]>("/products", { token, businessId })
      .then((r) => setProducts((r.data ?? []).filter((p) => p.isActive !== false)))
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load products."))
      .finally(() => setLoading(false));
  }, [token, businessId]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (q ? products.filter((p) => p.name.toLowerCase().includes(q) || codeOf(p).includes(q)) : products).slice(0, 200);
  }, [products, search]);
  const chosen = products.filter((p) => (copies[p.id] ?? 0) > 0);
  const total = chosen.reduce((s, p) => s + (copies[p.id] ?? 0), 0);
  const set = (id: string, n: number) => setCopies((c) => ({ ...c, [id]: Math.max(0, Math.min(99, Math.floor(n) || 0)) }));
  const pages = chosen.flatMap((p) => Array.from({ length: copies[p.id] ?? 0 }, (_, i) => ({ p, k: `${p.id}-${i}` })));

  return (
    <section className="lbl">
      <header className="lbl-head">
        <div>
          <h2>Shelf labels</h2>
          <p>Choose products, set how many labels each, then print. Each label shows the name, price and a barcode that your scanner reads at the till.</p>
        </div>
      </header>

      <div className="lbl-opts">
        <div className="lbl-sizes" role="radiogroup" aria-label="Label size">
          {(Object.keys(SIZES) as Size[]).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={size === s} className={size === s ? "on" : ""} onClick={() => setSize(s)}>
              <strong>{SIZES[s].label}</strong><small>{SIZES[s].note}</small>
            </button>
          ))}
        </div>
        <label className="lbl-check"><input type="checkbox" checked={showPrice} onChange={(e) => setShowPrice(e.target.checked)} /> Show the price</label>
      </div>

      <div className="lbl-bar">
        <input type="search" placeholder="Search by name or barcode" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="button" className="lbl-ghost" onClick={() => setCopies((c) => ({ ...c, ...Object.fromEntries(shown.filter((p) => codeOf(p)).map((p) => [p.id, c[p.id] || 1])) }))}>Select shown</button>
        <button type="button" className="lbl-ghost" onClick={() => setCopies({})} disabled={!total}>Clear</button>
        <button type="button" className="lbl-print" onClick={() => window.print()} disabled={!total}>Print {total ? `${total} label${total === 1 ? "" : "s"}` : "labels"}</button>
      </div>

      {loading ? <p className="lbl-empty">Loading products…</p> : shown.length === 0 ? <p className="lbl-empty">No products match. Add products first, then come back to print their labels.</p> : (
        <ul className="lbl-list">
          {shown.map((p) => {
            const code = codeOf(p), n = copies[p.id] ?? 0;
            return (
              <li key={p.id} className={n ? "on" : ""}>
                <div className="lbl-info">
                  <strong>{p.name}</strong>
                  <small>{code ? code : "No barcode or SKU"} · KSh {amount(p.sellingPrice)}{p.unitOfMeasure && p.unitOfMeasure !== "pc" ? ` per ${p.unitOfMeasure}` : ""}</small>
                </div>
                <div className="lbl-step">
                  <button type="button" aria-label={`Fewer labels for ${p.name}`} onClick={() => set(p.id, n - 1)} disabled={!n}>−</button>
                  <input type="number" min={0} max={99} value={n} aria-label={`Labels for ${p.name}`} disabled={!code} onChange={(e) => set(p.id, Number(e.target.value))} />
                  <button type="button" aria-label={`More labels for ${p.name}`} onClick={() => set(p.id, n + 1)} disabled={!code}>+</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className={`lbl-print-area lbl-${size}`} aria-hidden="true">
        {pages.map(({ p, k }) => (
          <div className="lbl-tag" key={k}>
            <div className="lbl-name">{p.name}</div>
            {showPrice && <div className="lbl-price">KSh {amount(p.sellingPrice)}{p.unitOfMeasure && p.unitOfMeasure !== "pc" ? <small>/{p.unitOfMeasure}</small> : null}</div>}
            <Bars code={codeOf(p)} />
          </div>
        ))}
      </div>
    </section>
  );
}
