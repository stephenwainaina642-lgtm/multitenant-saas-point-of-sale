import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import { useNotify } from "./useNotify";
import { describeOffer, type Offer, type Pack } from "./promotions";

type Row = Offer & { startsOn: string | null; endsOn: string | null; isActive: boolean };
type ProductLite = { id: string; name: string; sellingPrice: number | string; unitOfMeasure?: string };
const KINDS = [
  { id: "multibuy", label: "Multi-buy", hint: "Buy a set number for one price, e.g. 3 for KSh 500." },
  { id: "break", label: "Bulk price", hint: "From a quantity upward each one costs less, e.g. KSh 170 each from 12." },
  { id: "percent", label: "Percent off", hint: "A percentage off, optionally from a minimum quantity." },
] as const;
const L = { display: "grid", gap: 6 } as const;
type PackRow = Pack & { isActive: boolean; singlesCost: string };
const blankPack = { productId: "", name: "", units: "", price: "", barcode: "" };
const blank = { productId: "", kind: "multibuy", minQty: "3", value: "", startsOn: "", endsOn: "", name: "" };

/** Offers for supermarkets and shops: the till applies the best running offer per product by itself. */
export default function OffersWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const manage = can("products.manage");
  const [rows, setRows] = useState<Row[]>([]);
  const [products, setProducts] = useState<ProductLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const [form, setForm] = useState(blank);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [packs, setPacks] = useState<PackRow[]>([]);
  const [pf, setPf] = useState(blankPack);
  const [psearch, setPsearch] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [o, p, k] = await Promise.all([apiRequest<Row[]>("/promotions", { token, businessId }), apiRequest<ProductLite[]>("/products", { token, businessId }), apiRequest<PackRow[]>("/packs", { token, businessId })]);
      setRows(o.data ?? []); setProducts(p.data ?? []); setPacks(k.data ?? []);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load offers."); } finally { setLoading(false); }
  }, [token, businessId]);
  useEffect(() => { void load(); }, [load]);

  const chosen = products.find((p) => p.id === form.productId);
  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? products.filter((p) => p.name.toLowerCase().includes(q)).slice(0, 6) : [];
  }, [products, search]);
  const pchosen = products.find((p) => p.id === pf.productId);
  const pmatches = useMemo(() => { const q = psearch.trim().toLowerCase(); return q ? products.filter((p) => p.name.toLowerCase().includes(q)).slice(0, 6) : []; }, [products, psearch]);
  async function savePack(e: React.FormEvent) {
    e.preventDefault();
    if (!pf.productId) { setError("Pick the product this pack is made of."); return; }
    setBusy(true);
    try {
      await apiRequest("/packs", { method: "POST", token, businessId, body: { productId: pf.productId, name: pf.name, units: Number(pf.units), price: Number(pf.price), barcode: pf.barcode.trim() || undefined } });
      setMessage("Pack saved. It shows on the till under the product."); setPf(blankPack); setPsearch(""); await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save the pack."); } finally { setBusy(false); }
  }
  async function togglePack(k: PackRow) { try { await apiRequest(`/packs/${k.id}`, { method: "PUT", token, businessId, body: { isActive: !k.isActive } }); await load(); } catch (err) { setError(err instanceof Error ? err.message : "Could not change the pack."); } }
  async function removePack(k: PackRow) { if (!window.confirm(`Delete the pack "${k.name}" of ${k.productName}?`)) return; try { await apiRequest(`/packs/${k.id}`, { method: "DELETE", token, businessId }); await load(); } catch (err) { setError(err instanceof Error ? err.message : "Could not delete the pack."); } }
  const kind = KINDS.find((k) => k.id === form.kind)!;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form.productId) { setError("Pick the product this offer is for."); return; }
    setBusy(true);
    try {
      await apiRequest("/promotions", { method: "POST", token, businessId, body: { ...form, minQty: Number(form.minQty), value: Number(form.value), startsOn: form.startsOn || undefined, endsOn: form.endsOn || undefined, name: form.name.trim() || undefined } });
      setMessage("Offer saved. Tills pick it up the next time they load."); setForm(blank); setSearch(""); await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save the offer."); } finally { setBusy(false); }
  }
  async function toggle(r: Row) {
    try { await apiRequest(`/promotions/${r.id}`, { method: "PUT", token, businessId, body: { isActive: !r.isActive } }); await load(); } catch (err) { setError(err instanceof Error ? err.message : "Could not change the offer."); }
  }
  async function remove(r: Row) {
    if (!window.confirm(`Delete the offer "${r.name}"?`)) return;
    try { await apiRequest(`/promotions/${r.id}`, { method: "DELETE", token, businessId }); await load(); } catch (err) { setError(err instanceof Error ? err.message : "Could not delete the offer."); }
  }
  const status = (r: Row) => {
    const today = new Date().toISOString().slice(0, 10);
    if (!r.isActive) return "Off";
    if (r.startsOn && r.startsOn > today) return `Starts ${r.startsOn}`;
    if (r.endsOn && r.endsOn < today) return "Ended";
    return "Running";
  };

  return (
    <section style={{ display: "grid", gap: 16 }}>
      {manage && (
        <article className="panel" style={{ padding: 24 }}>
          <div className="panel-heading"><div><h2>New offer</h2><p>The till applies the best running offer for each product by itself. Offers never stack on the same product.</p></div></div>
          <form onSubmit={save} style={{ display: "grid", gap: 12, marginTop: 12, maxWidth: 560 }}>
            <label style={L}>Product
              {chosen ? (
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}><strong>{chosen.name}</strong> <span className="customer-secondary-text">{money(Number(chosen.sellingPrice))}</span>
                  <button type="button" className="button-secondary" onClick={() => setForm({ ...form, productId: "" })}>Change</button></div>
              ) : (
                <>
                  <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search for the product" />
                  {matches.map((p) => <button key={p.id} type="button" className="button-secondary" style={{ textAlign: "left" }} onClick={() => { setForm({ ...form, productId: p.id }); setSearch(""); }}>{p.name} · {money(Number(p.sellingPrice))}</button>)}
                </>
              )}
            </label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {KINDS.map((k) => <button key={k.id} type="button" className={form.kind === k.id ? "button-primary" : "button-secondary"} onClick={() => setForm({ ...form, kind: k.id, minQty: k.id === "multibuy" ? "3" : k.id === "break" ? "12" : "1" })}>{k.label}</button>)}
            </div>
            <p className="customer-secondary-text" style={{ margin: 0 }}>{kind.hint}</p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label style={L}>{form.kind === "percent" ? "From quantity" : form.kind === "multibuy" ? "Number of items" : "From quantity"}
                <input type="number" inputMode="decimal" min="0.001" step="any" value={form.minQty} onChange={(e) => setForm({ ...form, minQty: e.target.value })} required /></label>
              <label style={L}>{form.kind === "percent" ? "Percent off" : form.kind === "multibuy" ? "Price for the bundle (KSh)" : "Price each (KSh)"}
                <input type="number" inputMode="decimal" min="0" step="0.01" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} required /></label>
              <label style={L}>Starts (optional)<input type="date" value={form.startsOn} onChange={(e) => setForm({ ...form, startsOn: e.target.value })} /></label>
              <label style={L}>Ends (optional)<input type="date" value={form.endsOn} onChange={(e) => setForm({ ...form, endsOn: e.target.value })} /></label>
            </div>
            <label style={L}>Name on the till (optional)<input value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Weekend special" /></label>
            <button className="button-primary" type="submit" disabled={busy}>Save offer</button>
          </form>
        </article>
      )}
      <article className="panel" style={{ padding: 24 }}>
        <div className="panel-heading"><div><h2>Offers</h2><p>{rows.filter((r) => status(r) === "Running").length} running now.</p></div></div>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Offer</th><th>Product</th><th>Deal</th><th>Dates</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {loading ? <tr><td colSpan={6} className="empty-row">Loading...</td></tr>
                : rows.length === 0 ? <tr><td colSpan={6} className="empty-row">No offers yet. Add a multi-buy like "3 for KSh 500" above.</td></tr>
                : rows.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.name}</strong></td><td>{r.productName}</td><td>{describeOffer(r)}</td>
                    <td>{r.startsOn ?? "now"} to {r.endsOn ?? "open"}</td>
                    <td><span className={status(r) === "Running" ? "badge badge-success" : "badge"}>{status(r)}</span></td>
                    <td>{manage && <div style={{ display: "flex", gap: 6 }}><button type="button" className="button-secondary" onClick={() => toggle(r)}>{r.isActive ? "Turn off" : "Turn on"}</button><button type="button" className="button-secondary" onClick={() => remove(r)}>Delete</button></div>}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </article>
      <article className="panel" style={{ padding: 24 }}>
        <div className="panel-heading"><div><h2>Cartons and packs</h2><p>Sell a carton, dozen or bale of the same product at its own price. Stock stays counted in singles; the till adds the units and applies the pack price.</p></div></div>
        {manage && (
          <form onSubmit={savePack} style={{ display: "grid", gap: 12, marginTop: 12, maxWidth: 560 }}>
            <label style={L}>Product
              {pchosen ? (
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}><strong>{pchosen.name}</strong> <span className="customer-secondary-text">{money(Number(pchosen.sellingPrice))} each</span>
                  <button type="button" className="button-secondary" onClick={() => setPf({ ...pf, productId: "" })}>Change</button></div>
              ) : (
                <>
                  <input value={psearch} onChange={(e) => setPsearch(e.target.value)} placeholder="Search for the product" />
                  {pmatches.map((p) => <button key={p.id} type="button" className="button-secondary" style={{ textAlign: "left" }} onClick={() => { setPf({ ...pf, productId: p.id }); setPsearch(""); }}>{p.name} · {money(Number(p.sellingPrice))}</button>)}
                </>
              )}
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label style={L}>Pack name<input value={pf.name} maxLength={60} onChange={(e) => setPf({ ...pf, name: e.target.value })} placeholder="Carton of 24" required /></label>
              <label style={L}>Units in the pack<input type="number" inputMode="decimal" min="2" step="any" value={pf.units} onChange={(e) => setPf({ ...pf, units: e.target.value })} required /></label>
              <label style={L}>Pack price (KSh){pchosen && Number(pf.units) > 0 ? ` (singles: ${money(Number(pchosen.sellingPrice) * Number(pf.units))})` : ""}<input type="number" inputMode="decimal" min="0" step="0.01" value={pf.price} onChange={(e) => setPf({ ...pf, price: e.target.value })} required /></label>
              <label style={L}>Pack barcode (optional)<input value={pf.barcode} maxLength={100} onChange={(e) => setPf({ ...pf, barcode: e.target.value })} /></label>
            </div>
            <button className="button-primary" type="submit" disabled={busy}>Save pack</button>
          </form>
        )}
        <div className="table-scroll" style={{ marginTop: 16 }}>
          <table>
            <thead><tr><th>Pack</th><th>Product</th><th>Units</th><th>Pack price</th><th>Singles would cost</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {packs.length === 0 ? <tr><td colSpan={7} className="empty-row">No packs yet. Add a carton such as "Carton of 24".</td></tr>
                : packs.map((k) => (
                  <tr key={k.id}>
                    <td><strong>{k.name}</strong>{k.barcode ? <div className="customer-secondary-text">{k.barcode}</div> : null}</td><td>{k.productName}</td><td>{Number(k.units)}</td>
                    <td>{money(Number(k.price))}</td><td>{money(Number(k.singlesCost))}</td><td><span className={k.isActive ? "badge badge-success" : "badge"}>{k.isActive ? "On" : "Off"}</span></td>
                    <td>{manage && <div style={{ display: "flex", gap: 6 }}><button type="button" className="button-secondary" onClick={() => togglePack(k)}>{k.isActive ? "Turn off" : "Turn on"}</button><button type="button" className="button-secondary" onClick={() => removePack(k)}>Delete</button></div>}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </article>
    </section>
  );
}
