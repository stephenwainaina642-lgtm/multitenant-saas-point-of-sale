import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import { useNotify } from "./useNotify";
import "./PriceLevelsWorkspace.css";

type Level = { id: string; name: string; discountPercent: string; customers: number; overrides: number };
type Listing = { levels: Level[]; minMarginPercent: string | null };
type Product = { id: string; name: string; sku?: string | null; sellingPrice: number | string; costPrice?: number | string };
type PriceRow = { productId: string; name: string; sellingPrice: string; price: string };
type Cust = { id: string; name: string; phone: string | null; levelId: string | null };

/** What a level pays when the product has no price of its own: the percent off, to the cent. */
const fallback = (retail: number, pct: number) => Math.round((retail * 100 * (100 - pct)) / 100) / 100;

/** Retail, contractor and wholesale prices per customer, and the lowest margin the till may sell at. */
export default function PriceLevelsWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const manage = can("products.manage");
  const setMargin = can("settings.manage");
  const assign = can("customers.manage");
  const [data, setData] = useState<Listing>({ levels: [], minMarginPercent: null });
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Cust[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const [name, setName] = useState("");
  const [pct, setPct] = useState("5");
  const [margin, setMarginText] = useState("");
  const [open, setOpen] = useState<string>("");
  const [rows, setRows] = useState<Record<string, string>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const call = useCallback(<T,>(path: string, method = "GET", body?: unknown) => apiRequest<T>(path, { method: method as "GET", token, businessId, ...(body !== undefined && { body }) }), [token, businessId]);

  const load = useCallback(async () => {
    try {
      const [l, p, c] = await Promise.all([call<Listing>("/price-levels"), call<Product[]>("/products").catch(() => null), call<Cust[]>("/price-levels/customers").catch(() => null)]);
      if (l.data) { setData(l.data); setMarginText(l.data.minMarginPercent ?? ""); }
      if (p?.data) setProducts(p.data);
      if (c?.data) setCustomers(c.data);
      setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load price levels"); }
    finally { setLoading(false); }
  }, [call]);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); setMessage(ok); setError(""); await load(); } catch (e) { setError(e instanceof Error ? e.message : "That did not work"); } finally { setBusy(false); }
  };

  async function openLevel(id: string) {
    if (open === id) { setOpen(""); return; }
    try {
      const r = await call<{ prices: PriceRow[] }>(`/price-levels/${id}/prices`);
      setRows(Object.fromEntries((r.data?.prices ?? []).map((p) => [p.productId, p.price])));
      setEdits({}); setSearch(""); setOpen(id);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not open the level"); }
  }

  const current = data.levels.find((l) => l.id === open);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? products.filter((p) => p.name.toLowerCase().includes(q) || (p.sku ?? "").toLowerCase().includes(q)) : products.filter((p) => rows[p.id] !== undefined);
    return list.slice(0, 40);
  }, [products, rows, search]);
  const valueOf = (id: string) => (edits[id] !== undefined ? edits[id]! : rows[id] ?? "");

  async function savePrices() {
    if (!current) return;
    const prices = Object.entries(edits).map(([productId, v]) => ({ productId, price: v.trim() === "" ? null : Number(v) }));
    if (prices.some((p) => p.price !== null && (!Number.isFinite(p.price) || p.price < 0))) { setError("A price must be a number, zero or more"); return; }
    await act(async () => {
      await call(`/price-levels/${current.id}/prices`, "PUT", { prices });
      const r = await call<{ prices: PriceRow[] }>(`/price-levels/${current.id}/prices`);
      setRows(Object.fromEntries((r.data?.prices ?? []).map((p) => [p.productId, p.price])));
      setEdits({});
    }, "Prices saved");
  }

  if (loading) return <p className="pl-empty">Loading price levels…</p>;
  const floorBelow = (p: Product, level: number) => data.minMarginPercent !== null && Number(p.costPrice) > 0 && level < Number(p.costPrice) * (1 + Number(data.minMarginPercent) / 100);

  return (
    <section className="pl">
      <header className="pl-head">
        <p>Give contractors, wholesalers or regulars their own prices. A customer on a level is charged that level's price at the till automatically. Set a price for a product, or a percent off everything.</p>
      </header>

      <div className="pl-card">
        <h3>Minimum margin</h3>
        <p className="pl-note">The lowest profit on cost a cashier may sell at, after discounts. A cashier is stopped below it; managers and owners can override. Products with no cost price are not checked. Leave empty for no limit.</p>
        <div className="pl-row">
          <label>Minimum margin (%)<input type="number" min={0} max={1000} step="0.5" value={margin} placeholder="No limit" disabled={!setMargin} onChange={(e) => setMarginText(e.target.value)} /></label>
          {setMargin && <button type="button" className="pl-main" disabled={busy} onClick={() => void act(() => call("/price-levels/margin", "PUT", { minMarginPercent: margin }), margin === "" ? "Minimum margin removed" : `Minimum margin set to ${margin}%`)}>Save margin</button>}
        </div>
      </div>

      <div className="pl-card">
        <h3>Price levels</h3>
        {manage && (
          <form className="pl-row" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call("/price-levels", "POST", { name, discountPercent: Number(pct) }); setName(""); }, "Price level added"); }}>
            <label>Name<input value={name} maxLength={60} placeholder="Contractor" onChange={(e) => setName(e.target.value)} /></label>
            <label>Percent off normal price<input type="number" min={0} max={100} step="0.5" value={pct} onChange={(e) => setPct(e.target.value)} /></label>
            <button type="submit" className="pl-main" disabled={busy || !name.trim()}>Add level</button>
          </form>
        )}
        {!data.levels.length ? <p className="pl-empty">No price levels yet. Add one such as Contractor or Wholesale.</p> : (
          <ul className="pl-list">
            {data.levels.map((l) => (
              <li key={l.id} className={open === l.id ? "on" : ""}>
                <div className="pl-lvl">
                  <div><strong>{l.name}</strong><small>{Number(l.discountPercent)}% off · {l.customers} customer{l.customers === 1 ? "" : "s"} · {l.overrides} own price{l.overrides === 1 ? "" : "s"}</small></div>
                  <div className="pl-btns">
                    <button type="button" className="pl-ghost" onClick={() => void openLevel(l.id)}>{open === l.id ? "Close" : "Product prices"}</button>
                    {manage && <button type="button" className="pl-ghost" onClick={() => { const n = window.prompt("Percent off normal price", String(Number(l.discountPercent))); if (n !== null) void act(() => call(`/price-levels/${l.id}`, "PUT", { discountPercent: Number(n) }), "Level updated"); }}>Change %</button>}
                    {manage && <button type="button" className="pl-ghost danger" onClick={() => { if (window.confirm(`Delete "${l.name}"? Its customers go back to normal prices.`)) void act(() => call(`/price-levels/${l.id}`, "DELETE"), "Level deleted"); }}>Delete</button>}
                  </div>
                </div>
                {open === l.id && (
                  <div className="pl-prices">
                    <input type="search" placeholder="Search products to set a price" value={search} onChange={(e) => setSearch(e.target.value)} />
                    {!shown.length ? <p className="pl-empty">{search ? "No product matches." : "No product has its own price on this level. Search to add one."}</p> : (
                      <div className="pl-scroll"><table className="pl-table">
                        <thead><tr><th>Product</th><th className="num">Normal</th><th className="num">{l.name} price</th></tr></thead>
                        <tbody>{shown.map((p) => {
                          const own = valueOf(p.id);
                          const eff = own !== "" ? Number(own) : fallback(Number(p.sellingPrice), Number(l.discountPercent));
                          return (
                            <tr key={p.id}>
                              <td>{p.name}{floorBelow(p, eff) && <small className="bad"> Below your minimum margin</small>}</td>
                              <td className="num">{money(p.sellingPrice)}</td>
                              <td className="num"><input type="number" min={0} step="0.01" disabled={!manage} value={own} placeholder={String(fallback(Number(p.sellingPrice), Number(l.discountPercent)))} aria-label={`${l.name} price of ${p.name}`} onChange={(e) => setEdits((x) => ({ ...x, [p.id]: e.target.value }))} /></td>
                            </tr>
                          );
                        })}</tbody>
                      </table></div>
                    )}
                    {manage && <div className="pl-row"><button type="button" className="pl-main" disabled={busy || !Object.keys(edits).length} onClick={() => void savePrices()}>Save prices</button><small className="pl-note">An empty box means the level's percent off applies.</small></div>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {!!data.levels.length && (
        <div className="pl-card">
          <h3>Customers</h3>
          <p className="pl-note">Choose each customer's level. Customers with no level pay normal prices.</p>
          {!customers.length ? <p className="pl-empty">No customers yet.</p> : (
            <div className="pl-scroll"><table className="pl-table">
              <thead><tr><th>Customer</th><th>Level</th></tr></thead>
              <tbody>{customers.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}{c.phone && <small> {c.phone}</small>}</td>
                  <td><select value={c.levelId ?? ""} disabled={!assign || busy} aria-label={`Price level for ${c.name}`} onChange={(e) => void act(() => call(`/price-levels/customer/${c.id}`, "PUT", { levelId: e.target.value || null }), `${c.name} updated`)}>
                    <option value="">Normal prices</option>
                    {data.levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      )}
    </section>
  );
}
