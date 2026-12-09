import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import { useNotify } from "./useNotify";

type Ret = { id: string; supplierName: string; reason: string; note: string | null; totalValue: string; credited: boolean; creditApplied: string; creditLeft: string; createdAt: string; createdBy: string | null; itemCount: number };
type Supplier = { id: string; name: string };
type Product = { id: string; name: string; unitOfMeasure: string; costPrice: number | string; stockQuantity?: number | string; tracksStock?: boolean };
type Line = { productId: string; name: string; unit: string; quantity: string; unitCost: string };
const L = { display: "grid", gap: 6 } as const;
const REASONS: Record<string, string> = { damaged: "Damaged", expired: "Expired", wrong_item: "Wrong item delivered", other: "Other" };
const blank = { supplierId: "", reason: "damaged", note: "", credit: true };

/** Goods sent back to a supplier. The stock leaves at once; the value is taken off what you owe that supplier. */
export default function ReturnsWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const manage = can("purchases.create");
  const [rows, setRows] = useState<Ret[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const [form, setForm] = useState(blank);
  const [lines, setLines] = useState<Line[]>([]);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r, s, p] = await Promise.all([
        apiRequest<Ret[]>("/supplier-returns", { token, businessId }),
        apiRequest<Supplier[]>("/suppliers", { token, businessId }).catch(() => null),
        apiRequest<Product[]>("/products", { token, businessId }).catch(() => null),
      ]);
      setRows(r.data ?? []);
      if (s?.data) setSuppliers(s.data);
      if (p?.data) setProducts(p.data.filter((x) => x.tracksStock !== false));
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load returns."); } finally { setLoading(false); }
  }, [token, businessId]);
  useEffect(() => { void load(); }, [load]);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? products.filter((p) => p.name.toLowerCase().includes(q) && !lines.some((l) => l.productId === p.id)).slice(0, 6) : [];
  }, [products, search, lines]);
  const total = lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitCost) || 0), 0);
  const setLine = (id: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.productId === id ? { ...l, ...patch } : l)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form.supplierId) { setError("Choose the supplier first."); return; }
    if (lines.length === 0 || lines.some((l) => !(Number(l.quantity) > 0))) { setError("Add the products and how many go back."); return; }
    setBusy(true);
    try {
      const r = await apiRequest<Ret>("/supplier-returns", { method: "POST", token, businessId, body: { supplierId: form.supplierId, reason: form.reason, note: form.note.trim() || undefined, credit: form.credit ? "balance" : "none", items: lines.map((l) => ({ productId: l.productId, quantity: Number(l.quantity), unitCost: Number(l.unitCost) })) } });
      const d = r.data;
      setMessage(d && Number(d.creditLeft) > 0 ? `Return saved. ${money(d.creditApplied)} taken off what you owe; the supplier still owes you ${money(d.creditLeft)}.` : "Return saved. Stock updated.");
      setForm(blank); setLines([]); setSearch(""); await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save the return."); } finally { setBusy(false); }
  }

  return (
    <section style={{ display: "grid", gap: 16 }}>
      {manage && (
        <article className="panel" style={{ padding: 24 }}>
          <div className="panel-heading"><div><h2>Return goods to a supplier</h2><p>Damaged, expired or wrong items. The stock is taken out now, and the value comes off what you owe the supplier.</p></div></div>
          <form onSubmit={save} style={{ display: "grid", gap: 12, marginTop: 12, maxWidth: 720 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
              <label style={L}>Supplier
                <select value={form.supplierId} onChange={(e) => setForm({ ...form, supplierId: e.target.value })} required>
                  <option value="">Choose a supplier</option>
                  {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              <label style={L}>Reason
                <select value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })}>
                  {Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
            </div>
            <label style={L}>Note (optional)<input value={form.note} maxLength={500} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="For example: crates left in the sun" /></label>
            <label style={L}>Add a product
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search for a product to return" />
              {matches.map((p) => (
                <button key={p.id} type="button" className="button-secondary" style={{ textAlign: "left" }}
                  onClick={() => { setLines([...lines, { productId: p.id, name: p.name, unit: p.unitOfMeasure, quantity: "1", unitCost: String(Number(p.costPrice) || 0) }]); setSearch(""); }}>{p.name}</button>
              ))}
            </label>
            {lines.length > 0 && (
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Product</th><th>Quantity</th><th>Cost each</th><th></th></tr></thead>
                  <tbody>
                    {lines.map((l) => (
                      <tr key={l.productId}>
                        <td><strong>{l.name}</strong></td>
                        <td><input type="number" inputMode="decimal" min="0.001" step="any" value={l.quantity} aria-label={`Quantity of ${l.name}`} onChange={(e) => setLine(l.productId, { quantity: e.target.value })} style={{ width: 90 }} /> {l.unit}</td>
                        <td><input type="number" inputMode="decimal" min="0" step="any" value={l.unitCost} aria-label={`Cost of ${l.name}`} onChange={(e) => setLine(l.productId, { unitCost: e.target.value })} style={{ width: 100 }} /></td>
                        <td><button type="button" className="button-secondary" onClick={() => setLines(lines.filter((x) => x.productId !== l.productId))}>Remove</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={form.credit} onChange={(e) => setForm({ ...form, credit: e.target.checked })} /> Take the value off what I owe this supplier</label>
            <button className="button-primary" type="submit" disabled={busy || lines.length === 0}>{busy ? "Saving..." : `Return goods${total > 0 ? ` worth ${money(total)}` : ""}`}</button>
          </form>
        </article>
      )}
      <article className="panel" style={{ padding: 24 }}>
        <div className="panel-heading"><div><h2>Returns so far</h2><p>The latest returns from this branch.</p></div></div>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Date</th><th>Supplier</th><th>Reason</th><th>Items</th><th>Value</th><th>Credit</th></tr></thead>
            <tbody>
              {loading ? <tr><td colSpan={6} className="empty-row">Loading...</td></tr>
                : rows.length === 0 ? <tr><td colSpan={6} className="empty-row">No returns yet. Send back damaged or expired goods here so your stock and supplier balance stay right.</td></tr>
                : rows.map((r) => (
                  <tr key={r.id}>
                    <td>{new Date(r.createdAt).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric" })}<div className="customer-secondary-text">{r.createdBy ?? ""}</div></td>
                    <td><strong>{r.supplierName}</strong>{r.note && <div className="customer-secondary-text">{r.note}</div>}</td>
                    <td>{REASONS[r.reason] ?? r.reason}</td><td>{r.itemCount}</td><td>{money(r.totalValue)}</td>
                    <td>{!r.credited ? "None" : Number(r.creditLeft) > 0 ? `${money(r.creditApplied)} applied, ${money(r.creditLeft)} owed to you` : `${money(r.creditApplied)} applied`}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </article>
    </section>
  );
}
