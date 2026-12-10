import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import { useNotify } from "./useNotify";
import "./UnitsWorkspace.css";

type Product = { id: string; name: string; sku?: string | null; sellingPrice: number | string; unitOfMeasure: string; stockQuantity: number | string; tracksStock?: boolean; unitOf?: string };
type Unit = { id: string; name: string; price: string; barcode: string | null; unit: string; factor: string; available: string; costPerUnit: string };
type Listing = { product: { id: string; name: string; price: string; unit: string }; units: Unit[] };
const blank = { name: "", factor: "", price: "", unit: "", barcode: "" };

/** One stock item sold in several units: a bag, half a bag, a kilo. Each unit has its own price and barcode and takes its share of the one stock count. */
export default function UnitsWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const manage = can("products.manage");
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [form, setForm] = useState(blank);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const call = useCallback(<T,>(path: string, method = "GET", body?: unknown) => apiRequest<T>(path, { method: method as "GET", token, businessId, ...(body !== undefined && { body }) }), [token, businessId]);

  const loadProducts = useCallback(async () => {
    try { setProducts((await call<Product[]>("/products")).data ?? []); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load products"); }
    finally { setLoading(false); }
  }, [call]);
  useEffect(() => { void loadProducts(); }, [loadProducts]);

  const open = useCallback(async (id: string) => {
    setPicked(id); setForm(blank);
    try { setListing((await call<Listing>(`/units/product/${id}`)).data ?? null); } catch (e) { setError(e instanceof Error ? e.message : "Could not open the product"); }
  }, [call]);

  const mains = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => p.tracksStock !== false && !p.unitOf && (!q || p.name.toLowerCase().includes(q) || (p.sku ?? "").toLowerCase().includes(q))).slice(0, 30);
  }, [products, search]);

  const act = async (fn: () => Promise<Listing | undefined>, ok: string) => {
    setBusy(true);
    try { const l = await fn(); if (l) setListing(l); setMessage(ok); setError(""); await loadProducts(); } catch (e) { setError(e instanceof Error ? e.message : "That did not work"); } finally { setBusy(false); }
  };
  const main = listing?.product;
  const cost = Number(products.find((p) => p.id === picked)?.sellingPrice ?? 0);
  const fair = form.factor && Number(form.factor) > 0 ? Math.round(cost * Number(form.factor) * 100) / 100 : null;

  if (loading) return <p className="un-empty">Loading products…</p>;
  return (
    <section className="un">
      <header className="un-head"><p>Sell one stock item in more than one way: a bag and a half bag, a roll and a metre, a carton and a single. Every unit has its own price and barcode, and each sale takes its share off the one stock count.</p></header>

      <div className="un-card">
        <h3>1. Choose the product</h3>
        <input type="search" placeholder="Search a product that keeps stock" value={search} onChange={(e) => setSearch(e.target.value)} />
        <ul className="un-pick">
          {mains.map((p) => <li key={p.id}><button type="button" className={picked === p.id ? "on" : ""} onClick={() => void open(p.id)}><strong>{p.name}</strong><small>{money(p.sellingPrice)} per {p.unitOfMeasure} · {Number(p.stockQuantity)} in stock</small></button></li>)}
          {!mains.length && <li className="un-empty">No product matches.</li>}
        </ul>
      </div>

      {main && (
        <div className="un-card">
          <h3>2. Units of {main.name}</h3>
          <p className="un-note">Sold as 1 {main.unit} at {money(main.price)}. Add the other ways it is sold.</p>
          {!listing!.units.length ? <p className="un-empty">No other units yet.</p> : (
            <div className="un-scroll"><table className="un-table">
              <thead><tr><th>Unit</th><th className="num">Uses</th><th className="num">Price</th><th className="num">Cost</th><th className="num">Can sell</th><th /></tr></thead>
              <tbody>{listing!.units.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}{u.barcode && <small>{u.barcode}</small>}</td>
                  <td className="num">{Number(u.factor)} × {main.unit}</td>
                  <td className="num">{money(u.price)}</td>
                  <td className="num">{money(u.costPerUnit)}</td>
                  <td className="num">{Number(u.available)} {u.unit}</td>
                  <td className="un-act">{manage && <>
                    <button type="button" className="un-ghost" onClick={() => { const v = window.prompt(`New price for ${u.name}`, String(Number(u.price))); if (v !== null && v.trim() !== "") void act(async () => (await call<Listing>(`/units/${u.id}`, "PUT", { price: Number(v) })).data, "Price updated"); }}>Price</button>
                    <button type="button" className="un-ghost danger" onClick={() => { if (window.confirm(`Remove "${u.name}"? Past sales keep their history.`)) void act(async () => (await call<Listing>(`/units/${u.id}`, "DELETE")).data, "Unit removed"); }}>Remove</button>
                  </>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
          {manage && (
            <form className="un-form" onSubmit={(e) => { e.preventDefault(); void act(async () => { const l = (await call<Listing>(`/units/product/${picked}`, "POST", { name: form.name, factor: Number(form.factor), price: Number(form.price), unit: form.unit, barcode: form.barcode })).data; setForm(blank); return l; }, "Unit added"); }}>
              <label>Name at the till<input value={form.name} placeholder={`${main.name} - half`} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
              <label>How much of 1 {main.unit} it uses<input type="number" min="0.001" step="0.001" value={form.factor} placeholder="0.5" onChange={(e) => setForm({ ...form, factor: e.target.value })} /></label>
              <label>Price (KSh){fair !== null && <small> proportional: {fair}</small>}<input type="number" min="0" step="0.01" value={form.price} placeholder={fair !== null ? String(fair) : ""} onChange={(e) => setForm({ ...form, price: e.target.value })} /></label>
              <label>Unit name<input value={form.unit} placeholder="half bag" onChange={(e) => setForm({ ...form, unit: e.target.value })} /></label>
              <label>Barcode (optional)<input value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} /></label>
              <button type="submit" className="un-main" disabled={busy || !form.name.trim() || !form.factor || form.price === ""}>Add unit</button>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
