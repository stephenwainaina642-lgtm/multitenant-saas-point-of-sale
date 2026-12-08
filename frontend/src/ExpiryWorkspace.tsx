import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import { useNotify } from "./useNotify";

type Item = { id: string; productId: string; productName: string; unit: string; batchNo: string | null; expiryDate: string; remaining: string; value: number; daysLeft: number; status: "expired" | "soon" | "ok" };
type Soon = { days: number; items: Item[]; totals: { expired: number; expiredValue: number; soon: number } };
type ProductLite = { id: string; name: string; unitOfMeasure: string; tracksStock?: boolean };
const L = { display: "grid", gap: 6 } as const;
const blank = { productId: "", batchNo: "", expiryDate: "", quantity: "", addToStock: true };

/** Expired and soon-to-expire stock. Record each delivery's expiry date; what is left per delivery is worked out assuming the oldest sells first. */
export default function ExpiryWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const manage = can("inventory.adjust");
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Soon | null>(null);
  const [products, setProducts] = useState<ProductLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const [form, setForm] = useState(blank);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, p] = await Promise.all([apiRequest<Soon>(`/expiry/soon?days=${days}`, { token, businessId }), products.length ? Promise.resolve(null) : apiRequest<ProductLite[]>("/products", { token, businessId })]);
      setData(s.data ?? null);
      if (p?.data) setProducts(p.data.filter((x) => x.tracksStock !== false));
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load expiry dates."); } finally { setLoading(false); }
  }, [token, businessId, days, products.length]);
  useEffect(() => { void load(); }, [load]);

  const chosen = products.find((p) => p.id === form.productId);
  const matches = useMemo(() => { const q = search.trim().toLowerCase(); return q ? products.filter((p) => p.name.toLowerCase().includes(q)).slice(0, 6) : []; }, [products, search]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form.productId) { setError("Pick the product first."); return; }
    setBusy(true);
    try {
      await apiRequest("/expiry", { method: "POST", token, businessId, body: { productId: form.productId, batchNo: form.batchNo.trim() || undefined, expiryDate: form.expiryDate, quantity: Number(form.quantity), addToStock: form.addToStock } });
      setMessage(form.addToStock ? "Delivery recorded and added to stock." : "Expiry date recorded."); setForm(blank); setSearch(""); await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save."); } finally { setBusy(false); }
  }
  async function writeOff(i: Item) {
    if (!window.confirm(`Write off ${Number(i.remaining)} ${i.unit} of ${i.productName} (${money(i.value)} at cost)? This removes it from stock.`)) return;
    try {
      await apiRequest("/inventory", { method: "POST", token, businessId, body: { productId: i.productId, type: "OUT", quantity: Number(i.remaining), reference: "EXPIRED", notes: `Expired${i.batchNo ? ` batch ${i.batchNo}` : ""} (${i.expiryDate})` } });
      setMessage("Written off."); await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not write off."); }
  }
  const tone = (s: Item["status"]) => (s === "expired" ? "#b42318" : s === "soon" ? "#b54708" : "#176b4d");

  return (
    <section style={{ display: "grid", gap: 16 }}>
      <article className="panel" style={{ padding: 24 }}>
        <div className="panel-heading"><div><h2>Expiry dates</h2>
          <p>{data ? `${data.totals.expired} expired (${money(data.totals.expiredValue)} at cost) and ${data.totals.soon} expiring within ${data.days} days.` : "Checking your shelves..."}</p></div>
          <select aria-label="Look ahead" value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ width: "auto" }}>
            {[7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>Next {d} days</option>)}
          </select>
        </div>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Product</th><th>Batch</th><th>Expires</th><th>On shelf</th><th>Value</th>{manage && <th></th>}</tr></thead>
            <tbody>
              {loading && !data ? <tr><td colSpan={6} className="empty-row">Loading...</td></tr>
                : !data || data.items.length === 0 ? <tr><td colSpan={6} className="empty-row">Nothing is expired or about to expire. Record expiry dates when new stock arrives.</td></tr>
                : data.items.map((i) => (
                  <tr key={i.id}>
                    <td><strong>{i.productName}</strong></td><td>{i.batchNo ?? "-"}</td>
                    <td style={{ color: tone(i.status), fontWeight: 700 }}>{i.expiryDate}<div className="customer-secondary-text" style={{ color: tone(i.status) }}>{i.daysLeft < 0 ? `expired ${-i.daysLeft} day${i.daysLeft === -1 ? "" : "s"} ago` : i.daysLeft === 0 ? "expires today" : `in ${i.daysLeft} day${i.daysLeft === 1 ? "" : "s"}`}</div></td>
                    <td>{Number(i.remaining).toLocaleString("en-KE", { maximumFractionDigits: 3 })} {i.unit}</td><td>{money(i.value)}</td>
                    {manage && <td>{i.status === "expired" && <button type="button" className="button-secondary" onClick={() => writeOff(i)}>Write off</button>}</td>}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </article>
      {manage && (
        <article className="panel" style={{ padding: 24 }}>
          <div className="panel-heading"><div><h2>Record a delivery</h2><p>Enter the expiry date from the pack. Tick the box to add the quantity to stock at the same time.</p></div></div>
          <form onSubmit={save} style={{ display: "grid", gap: 12, marginTop: 12, maxWidth: 560 }}>
            <label style={L}>Product
              {chosen ? (
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}><strong>{chosen.name}</strong><button type="button" className="button-secondary" onClick={() => setForm({ ...form, productId: "" })}>Change</button></div>
              ) : (
                <>
                  <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search for the product" />
                  {matches.map((p) => <button key={p.id} type="button" className="button-secondary" style={{ textAlign: "left" }} onClick={() => { setForm({ ...form, productId: p.id }); setSearch(""); }}>{p.name}</button>)}
                </>
              )}
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label style={L}>Expiry date<input type="date" value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} required /></label>
              <label style={L}>Quantity{chosen ? ` (${chosen.unitOfMeasure})` : ""}<input type="number" inputMode="decimal" min="0.001" step="any" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} required /></label>
              <label style={L}>Batch number (optional)<input value={form.batchNo} maxLength={100} onChange={(e) => setForm({ ...form, batchNo: e.target.value })} /></label>
            </div>
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={form.addToStock} onChange={(e) => setForm({ ...form, addToStock: e.target.checked })} /> Also add this quantity to stock</label>
            <button className="button-primary" type="submit" disabled={busy}>Save</button>
          </form>
        </article>
      )}
    </section>
  );
}
