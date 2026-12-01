import { can } from "./permissions";
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api/client";
import { useNotify } from "./useNotify";
import OfflineShortfallsPanel from "./OfflineShortfallsPanel";
import Letterhead from "./Letterhead";
import { money } from "./money";

type Product = {
  id: string;
  name: string;
  sku: string | null;
  stockQuantity: number | string;
  minimumStock: number | string;
  unitOfMeasure: string;
  sellingPrice?: number | string;
  categoryName?: string | null;
};

type Movement = {
  id: string;
  productId: string;
  productName: string;
  sku: string | null;
  unitOfMeasure: string;
  type: string;
  quantity: number | string;
  reference: string | null;
  notes: string | null;
  createdAt: string;
};

const numberValue = (value: number | string) => Number(value) || 0;
const quantityText = (value: number | string) =>
  numberValue(value).toLocaleString("en-KE", { maximumFractionDigits: 3 });

export default function InventoryWorkspace() {
  const [products, setProducts] = useState<Product[]>([]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const [search, setSearch] = useState("");
  const [productId, setProductId] = useState("");
  const [type, setType] = useState<"IN" | "OUT" | "ADJUSTMENT">("IN");
  const [quantity, setQuantity] = useState("");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");

  // Everything that can still be sold: more than zero in stock. Sold-out items are left out.
  const [listMode, setListMode] = useState<"stock" | "restock" | "prices">("stock");
  const restock = listMode === "restock";
  const priceList = listMode === "prices"; // a customer price list: what is in stock, with prices but no quantities
  const available = useMemo(
    () => products
      .filter((p) => {
        const stock = numberValue(p.stockQuantity);
        const minimum = numberValue(p.minimumStock);
        // "Restock" = sold out, or at or below the minimum the owner set.
        return restock ? stock <= 0 || (minimum > 0 && stock <= minimum) : stock > 0;
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
    [products, restock]
  );
  const listTitle = restock ? "Items to restock" : priceList ? "Price list" : "Available stock";
  const printedAt = new Date().toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" });

  const [showPrices, setShowPrices] = useState(true);
  const [textOpen, setTextOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  // Plain text for WhatsApp: one block per category (e.g. Men / Women), *bold* headings, one line per item.
  const stockText = useMemo(() => {
    const groups = new Map<string, Product[]>();
    for (const p of available) {
      const key = (p.categoryName || "").trim() || "Other";
      groups.set(key, [...(groups.get(key) ?? []), p]);
    }
    const names = [...groups.keys()].sort((a, b) => (a === "Other" ? 1 : b === "Other" ? -1 : a.localeCompare(b)));
    const businessName = sessionStorage.getItem("pos_business_name") || listTitle;
    const date = new Date().toLocaleDateString("en-KE", { dateStyle: "medium" });
    const lines = [`*${businessName} - ${listTitle.toLowerCase()}*`, date, ""];
    for (const name of names) {
      lines.push(`*${name}*`);
      for (const p of groups.get(name)!) {
        if (priceList) { lines.push(`- ${p.name}${p.sellingPrice !== undefined ? ` - ${money(p.sellingPrice)}` : ""}`); continue; }
        const qty = restock && numberValue(p.stockQuantity) <= 0 ? "sold out" : `${quantityText(p.stockQuantity)} ${p.unitOfMeasure}${restock ? " left" : ""}`;
        lines.push(`- ${p.name} (${qty})${showPrices && p.sellingPrice !== undefined ? ` - ${money(p.sellingPrice)}` : ""}`);
      }
      lines.push("");
    }
    return lines.join("\n").trim();
  }, [available, showPrices, listTitle]);

  async function copyStockText() {
    const box = document.getElementById("stock-text-box") as HTMLTextAreaElement | null;
    try {
      await navigator.clipboard.writeText(box ? box.value : stockText);
    } catch {
      // Plain-http tills have no clipboard access; select the text and use the older copy command.
      if (box) { box.focus(); box.select(); document.execCommand("copy"); }
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2500);
  }

  function downloadAvailableCsv() {
    const cell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = priceList
      ? [["Product", "Category", "Selling price (KSh)"], ...available.map((p) => [p.name, p.categoryName ?? "", p.sellingPrice === undefined ? "" : numberValue(p.sellingPrice)])]
      : [["Product", "SKU", "In stock", "Unit", "Minimum", "Selling price (KSh)"],
      ...available.map((p) => [p.name, p.sku ?? "", numberValue(p.stockQuantity), p.unitOfMeasure, numberValue(p.minimumStock), p.sellingPrice === undefined ? "" : numberValue(p.sellingPrice)])];
    const csv = rows.map((r) => r.map(cell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8;" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `nexaPOS-${restock ? "restock-list" : priceList ? "price-list" : "available-stock"}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link); link.click(); link.remove();
    URL.revokeObjectURL(url);
  }

  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";

  const loadData = useCallback(async () => {
    if (!token || !businessId) {
      setError("Your session or selected business is missing. Please sign in again.");
      setLoading(false);
      return;
    }

    setError("");
    try {
      const [productResponse, movementResponse] = await Promise.all([
        apiRequest<Product[]>("/products", { token, businessId }),
        apiRequest<Movement[]>("/inventory", { token, businessId }),
      ]);

      const nextProducts = productResponse.data ?? [];
      setProducts(nextProducts);
      setMovements(movementResponse.data ?? []);

      setProductId((current) =>
        nextProducts.some((product) => product.id === current)
          ? current
          : nextProducts[0]?.id ?? ""
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load inventory.");
    } finally {
      setLoading(false);
    }
  }, [token, businessId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const selectedProduct = products.find((product) => product.id === productId);

  const lowStockProducts = useMemo(
    () => products.filter((product) => {
      const stock = numberValue(product.stockQuantity);
      const minimum = numberValue(product.minimumStock);
      return stock <= 0 || (minimum > 0 && stock <= minimum);
    }),
    [products]
  );

  const filteredProducts = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return products;
    return products.filter((product) =>
      [product.name, product.sku ?? ""].some((value) =>
        value.toLowerCase().includes(query)
      )
    );
  }, [products, search]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");

    const parsedQuantity = Number(quantity);
    if (!productId) {
      setError("Create or select a product before recording a stock movement.");
      return;
    }
    if (!Number.isFinite(parsedQuantity) || parsedQuantity < 0) {
      setError("Enter a valid quantity of zero or more.");
      return;
    }
    if (type !== "ADJUSTMENT" && parsedQuantity <= 0) {
      setError("Stock received and stock out quantities must be greater than zero.");
      return;
    }

    setSaving(true);
    try {
      await apiRequest("/inventory", {
        method: "POST",
        token,
        businessId,
        body: {
          productId,
          type,
          quantity: parsedQuantity,
          reference: reference.trim() || undefined,
          notes: notes.trim() || undefined,
        },
      });

      setMessage(
        type === "IN"
          ? "Stock received successfully."
          : type === "OUT"
            ? "Stock out recorded successfully."
            : "Physical stock count saved successfully."
      );
      setQuantity("");
      setReference("");
      setNotes("");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save stock movement.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="inventory-workspace">
      <style>{`
        .inventory-workspace { display: grid; gap: 22px; padding-bottom: 24px; }
        .inventory-summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
        .inventory-stat, .inventory-panel { background: var(--panel, #fff); border: 1px solid var(--border, #e6e9ef); border-radius: 14px; padding: 20px; min-width: 0; }
        .inventory-stat span { display:block; color: var(--muted, #697386); font-size: 13px; margin-bottom: 10px; }
        .inventory-stat strong { font-size: 26px; }
        .inventory-panel h2 { margin: 0 0 5px; font-size: 17px; }
        .inventory-muted { color: var(--muted, #697386); font-size: 13px; margin: 0 0 18px; }
        .inventory-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
        .inventory-field { display: grid; gap: 7px; font-size: 13px; font-weight: 600; }
        .inventory-field input, .inventory-field select, .inventory-field textarea, .inventory-search { width: 100%; min-width: 0; box-sizing: border-box; border: 1px solid var(--border, #dfe3eb); background: var(--input-bg, #fff); color: inherit; border-radius: 8px; padding: 11px 12px; font: inherit; font-weight: 400; }
        .inventory-field textarea { resize: vertical; min-height: 76px; }
        .inventory-wide { grid-column: 1 / -1; }
        .inventory-submit { border: 0; border-radius: 8px; background: var(--primary, #176b53); color: white; padding: 12px 16px; font-weight: 600; cursor: pointer; }
        .inventory-submit:disabled { opacity: .6; cursor: wait; }
        .inventory-alert { border-radius: 8px; padding: 11px 13px; font-size: 13px; }
        .inventory-error { background: #fff0f0; color: #a12626; }
        .inventory-success { background: #eaf8f0; color: #176b43; }
        .inventory-table-wrap { overflow-x: auto; }
        .inventory-table { border-collapse: collapse; width: 100%; font-size: 13px; }
        .inventory-table th, .inventory-table td { padding: 12px 10px; text-align: left; border-bottom: 1px solid var(--border, #e9ecf2); white-space: nowrap; }
        .inventory-table th { color: var(--muted, #697386); font-size: 11px; letter-spacing: .04em; }
        .inventory-pill { display: inline-block; border-radius: 20px; padding: 4px 8px; font-size: 11px; font-weight: 700; background: #eaf8f0; color: #176b43; }
        .inventory-pill.low { background: #fff0e5; color: #a54d08; }
        .inventory-search { max-width: 300px; margin: 14px 0; }
        .inventory-empty { color: var(--muted, #697386); padding: 20px 0; font-size: 13px; }
        @media (max-width: 700px) { .inventory-summary { grid-template-columns: 1fr; } .inventory-form { grid-template-columns: 1fr; } .inventory-wide { grid-column: auto; } .inventory-stat strong { font-size: 22px; } }
      `}</style>


      <section className="inventory-summary">
        <div className="inventory-stat">
          <span>Active products</span>
          <strong>{loading ? "—" : products.length}</strong>
        </div>
        <div className="inventory-stat">
          <span>Low stock / out of stock</span>
          <strong>{loading ? "—" : lowStockProducts.length}</strong>
        </div>
        <div className="inventory-stat">
          <span>Recorded movements</span>
          <strong>{loading ? "—" : movements.length}</strong>
        </div>
      </section>

      {can("inventory.view") && <OfflineShortfallsPanel />}

      <section className="inventory-panel">
        <h2>Record a stock movement</h2>
        <p className="inventory-muted">
          Receive stock, record stock leaving, or reconcile stock against a physical count.
        </p>

        {can("inventory.adjust") && (
        <form className="inventory-form" onSubmit={handleSubmit}>
          <label className="inventory-field">
            Product
            <select value={productId} onChange={(event) => setProductId(event.target.value)} required>
              {products.length === 0 && <option value="">No active products available</option>}
              {products.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name} — current: {quantityText(product.stockQuantity)} {product.unitOfMeasure}
                </option>
              ))}
            </select>
          </label>

          <label className="inventory-field">
            Movement type
            <select
              value={type}
              onChange={(event) => {
                setType(event.target.value as "IN" | "OUT" | "ADJUSTMENT");
                setQuantity("");
              }}
            >
              <option value="IN">Stock received (IN)</option>
              <option value="OUT">Stock out (OUT)</option>
              <option value="ADJUSTMENT">Physical stock count</option>
            </select>
          </label>

          <label className="inventory-field">
            {type === "ADJUSTMENT" ? "Actual counted quantity" : "Quantity"}
            <input
              type="number"
              min={type === "ADJUSTMENT" ? "0" : "0.001"}
              step="0.001"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              placeholder={type === "ADJUSTMENT" ? "Enter total physically counted" : "Enter quantity"}
              required
            />
            {type === "ADJUSTMENT" && selectedProduct && (
              <>
                <span className="inventory-muted">
                  Current system quantity: {quantityText(selectedProduct.stockQuantity)} {selectedProduct.unitOfMeasure}
                </span>
                <span className="inventory-muted">
                  Enter the total quantity physically counted. The system will automatically calculate the difference and update stock.
                </span>
              </>
            )}
          </label>

          <label className="inventory-field">
            Reference (optional)
            <input value={reference} onChange={(event) => setReference(event.target.value)} maxLength={100} placeholder="e.g. GRN-001 or COUNT-001" />
          </label>

          <label className="inventory-field inventory-wide">
            Notes (optional)
            <textarea value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Reason for movement, supplier delivery, damaged items..." />
          </label>

          <div className="inventory-wide">
            <button className="inventory-submit" type="submit" disabled={saving || loading || products.length === 0}>
              {saving ? "Saving..." : type === "IN" ? "+ Record stock received" : type === "OUT" ? "- Record stock out" : "Save physical count"}
            </button>
          </div>
        </form>
        )}
      </section>

      <section className="inventory-panel">
        <h2>Current stock</h2>
        <p className="inventory-muted">Live quantities from your selected business.</p>
        <div className="no-print" style={{ display: "flex", gap: 10, flexWrap: "wrap", margin: "4px 0 12px", alignItems: "center" }}>
          <select aria-label="Which list" value={listMode} onChange={(e) => setListMode(e.target.value as "stock" | "restock" | "prices")} style={{ padding: "8px 10px", borderRadius: 8 }}>
            <option value="stock">List: items in stock</option>
            <option value="prices">List: price list for customers (in stock, no quantities)</option>
            <option value="restock">List: items to restock (low or sold out)</option>
          </select>
          <button type="button" className="button-secondary" disabled={loading || available.length === 0} onClick={() => window.print()}>Print {restock ? "restock list" : priceList ? "price list" : "available stock"} ({available.length})</button>
          <button type="button" className="button-secondary" disabled={loading || available.length === 0} onClick={downloadAvailableCsv}>Download {restock ? "restock list" : priceList ? "price list" : "available stock"} (CSV)</button>
          <button type="button" className="button-secondary" disabled={loading || available.length === 0} onClick={() => setTextOpen((v) => !v)}>{textOpen ? "Hide text list" : "Text list for WhatsApp"}</button>
        </div>
        {textOpen && (
          <div className="no-print" style={{ display: "grid", gap: 8, margin: "0 0 14px" }}>
            <p className="inventory-muted" style={{ margin: 0 }}>Grouped by product category (for example Men and Women). Copy it and paste into WhatsApp. You can edit it first.</p>
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={showPrices || priceList} disabled={priceList} onChange={(e) => setShowPrices(e.target.checked)} /> Show prices
            </label>
            <textarea id="stock-text-box" key={stockText} defaultValue={stockText} rows={12} style={{ width: "100%", fontFamily: "inherit", padding: 10, borderRadius: 8, border: "1px solid #cfd8d2" }} />
            <div><button type="button" className="button-secondary" onClick={copyStockText}>{copied ? "Copied" : "Copy text"}</button></div>
          </div>
        )}
        <input className="inventory-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search product or SKU..." />
        <div className="inventory-table-wrap">
          <table className="inventory-table">
            <thead>
              <tr><th>Product</th><th>SKU</th><th>In stock</th><th>Minimum</th><th>Status</th></tr>
            </thead>
            <tbody>
              {filteredProducts.map((product) => {
                const stock = numberValue(product.stockQuantity);
                const minimum = numberValue(product.minimumStock);
                const low = stock <= 0 || (minimum > 0 && stock <= minimum);
                return (
                  <tr key={product.id}>
                    <td><strong>{product.name}</strong></td>
                    <td>{product.sku || "—"}</td>
                    <td>{quantityText(product.stockQuantity)} {product.unitOfMeasure}</td>
                    <td>{quantityText(product.minimumStock)} {product.unitOfMeasure}</td>
                    <td><span className={`inventory-pill${low ? " low" : ""}`}>{stock <= 0 ? "Out of stock" : low ? "Low stock" : "In stock"}</span></td>
                  </tr>
                );
              })}
              {!loading && filteredProducts.length === 0 && (
                <tr><td colSpan={5} className="inventory-empty">No matching active products found.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <div className="sale-receipt-print-area stock-print-area">
        <header className="sale-receipt-header">
          <Letterhead />
          <h1>{listTitle.toUpperCase()}</h1>
          <p>{printedAt} · {available.length} item{available.length === 1 ? "" : "s"}{restock ? " to restock" : priceList ? "" : " in stock"}</p>
        </header>
        <table className="receipt-items-table" style={{ minWidth: 0, width: "100%" }}>
          <thead><tr><th style={{ textAlign: "left" }}>Product</th>{!priceList && <th>SKU</th>}{!priceList && <th>In stock</th>}{restock && <th>Minimum</th>}<th>Price</th></tr></thead>
          <tbody>
            {available.map((p) => (
              <tr key={p.id}>
                <td style={{ textAlign: "left" }}><strong>{p.name}</strong></td>
                {!priceList && <td>{p.sku || "—"}</td>}
                {!priceList && <td>{quantityText(p.stockQuantity)} {p.unitOfMeasure}</td>}
                {restock && <td>{quantityText(p.minimumStock)} {p.unitOfMeasure}</td>}
                <td>{p.sellingPrice === undefined ? "—" : money(p.sellingPrice)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <section className="inventory-panel">
        <h2>Movement history</h2>
        <p className="inventory-muted">The most recent inventory movements appear first.</p>
        <div className="inventory-table-wrap">
          <table className="inventory-table">
            <thead>
              <tr><th>Date</th><th>Product</th><th>Type</th><th>Change</th><th>Reference</th><th>Notes</th></tr>
            </thead>
            <tbody>
              {movements.map((movement) => {
                const amount = numberValue(movement.quantity);
  const displayedAmount =
    movement.type === "OUT" ? -Math.abs(amount) : amount;
                return (
                  <tr key={movement.id}>
                    <td>{new Date(movement.createdAt).toLocaleString("en-KE")}</td>
                    <td>{movement.productName}</td>
                    <td>{movement.type}</td>
                    <td>
  {displayedAmount > 0 ? "+" : ""}
  {quantityText(displayedAmount)} {movement.unitOfMeasure}
</td>
                    <td>{movement.reference || "—"}</td>
                    <td>{movement.notes || "—"}</td>
                  </tr>
                );
              })}
              {!loading && movements.length === 0 && (
                <tr><td colSpan={6} className="inventory-empty">No stock movements have been recorded yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
