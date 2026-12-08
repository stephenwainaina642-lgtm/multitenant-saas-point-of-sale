import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Camera } from "lucide-react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import { useNotify } from "./useNotify";
import BarcodeScanner, { type ScanFeedback } from "./BarcodeScanner";

type Head = { id: string; name: string; status: string; createdAt: string; approvedAt: string | null; linesCounted: number; createdBy: string | null };
type Line = { productId: string; name: string; sku: string | null; unit: string; expected: string; counted: string; variance: string; varianceValue: number; countedAt: string };
type Detail = Head & { lines: Line[]; totals: { gain: number; loss: number; net: number; withDifference: number } };
type ProductLite = { id: string; name: string; sku: string | null; barcode?: string | null; unitOfMeasure: string; stockQuantity: number | string; tracksStock?: boolean };
const L = { display: "grid", gap: 6 } as const;
const num = (s: string) => Number(s).toLocaleString("en-KE", { maximumFractionDigits: 3 });

/** Count the shelves, see what differs from the system, then approve to correct the stock. Nothing changes until approval. */
export default function StocktakeWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const manage = can("inventory.adjust");
  const [list, setList] = useState<Head[]>([]);
  const [open, setOpen] = useState<Detail | null>(null);
  const [products, setProducts] = useState<ProductLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const [name, setName] = useState("");
  const [search, setSearch] = useState("");
  const [current, setCurrent] = useState<ProductLite | null>(null);
  const [qty, setQty] = useState("");
  const [scanning, setScanning] = useState(false);
  const [addOne, setAddOne] = useState(true);
  const [busy, setBusy] = useState(false);
  const qtyRef = useRef<HTMLInputElement | null>(null);
  const openRef = useRef<Detail | null>(null);
  openRef.current = open;

  const loadList = useCallback(async () => {
    setLoading(true);
    try { setList((await apiRequest<Head[]>("/stocktakes", { token, businessId })).data ?? []); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load stock-takes."); } finally { setLoading(false); }
  }, [token, businessId]);
  useEffect(() => { void loadList(); }, [loadList]);

  const openIt = useCallback(async (id: string) => {
    try {
      const [d, p] = await Promise.all([apiRequest<Detail>(`/stocktakes/${id}`, { token, businessId }), products.length ? Promise.resolve(null) : apiRequest<ProductLite[]>("/products", { token, businessId })]);
      setOpen(d.data ?? null);
      if (p?.data) setProducts(p.data.filter((x) => x.tracksStock !== false));
    } catch (e) { setError(e instanceof Error ? e.message : "Could not open the stock-take."); }
  }, [token, businessId, products.length]);

  async function start() {
    setBusy(true);
    try { const r = await apiRequest<Detail>("/stocktakes", { method: "POST", token, businessId, body: { name } }); setName(""); await loadList(); if (r.data) await openIt(r.data.id); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not start the stock-take."); } finally { setBusy(false); }
  }

  async function count(body: Record<string, unknown>): Promise<ScanFeedback> {
    const d = openRef.current; if (!d) return;
    try {
      const r = await apiRequest<{ productId: string; name: string; counted: string }>(`/stocktakes/${d.id}/count`, { method: "PUT", token, businessId, body });
      const fresh = await apiRequest<Detail>(`/stocktakes/${d.id}`, { token, businessId });
      if (fresh.data) setOpen(fresh.data);
      return { ok: true, text: `${r.data?.name}: ${num(r.data?.counted ?? "0")}` };
    } catch (e) { const text = e instanceof Error ? e.message : "Could not record the count."; setError(text); return { ok: false, text }; }
  }

  async function onScan(code: string): Promise<ScanFeedback> {
    const p = products.find((x) => x.barcode === code || x.sku === code);
    if (!p) return { ok: false, text: `No product with code ${code}` };
    if (addOne) {
      const already = Number(openRef.current?.lines.find((l) => l.productId === p.id)?.counted ?? 0);
      return count({ productId: p.id, counted: already + 1 });
    }
    setCurrent(p); setQty(""); setScanning(false); setTimeout(() => qtyRef.current?.focus(), 50);
  }

  const matches = useMemo(() => { const q = search.trim().toLowerCase(); return q ? products.filter((p) => p.name.toLowerCase().includes(q) || (p.sku ?? "").toLowerCase().includes(q) || (p.barcode ?? "") === q).slice(0, 6) : []; }, [products, search]);

  async function saveCurrent(e: React.FormEvent) {
    e.preventDefault(); if (!current) return;
    const r = await count({ productId: current.id, counted: Number(qty) });
    if (r && r.ok) { setCurrent(null); setQty(""); setSearch(""); }
  }
  async function finish(kind: "approve" | "cancel") {
    if (!open) return;
    if (kind === "approve" && !window.confirm(`Correct the stock for ${open.totals.withDifference} product(s) with a difference? This cannot be undone.`)) return;
    if (kind === "cancel" && !window.confirm("Cancel this stock-take? Nothing will change in your stock.")) return;
    setBusy(true);
    try { await apiRequest(`/stocktakes/${open.id}/${kind}`, { method: "POST", token, businessId, body: {} }); setMessage(kind === "approve" ? "Stock corrected." : "Stock-take cancelled."); setOpen(null); await loadList(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not finish the stock-take."); } finally { setBusy(false); }
  }
  async function removeLine(l: Line) {
    if (!open) return;
    try { await apiRequest(`/stocktakes/${open.id}/lines/${l.productId}`, { method: "DELETE", token, businessId }); await openIt(open.id); } catch (e) { setError(e instanceof Error ? e.message : "Could not remove the line."); }
  }

  if (open) {
    const editable = open.status === "open" && manage;
    return (
      <section style={{ display: "grid", gap: 16 }}>
        <article className="panel" style={{ padding: 24 }}>
          <div className="panel-heading">
            <div><h2>{open.name}</h2><p>{open.status === "open" ? "Count what is on the shelf. Stock changes only when you approve." : `This stock-take was ${open.status}.`}</p></div>
            <button type="button" className="button-secondary" onClick={() => { setOpen(null); void loadList(); }}>Back</button>
          </div>
          {editable && (
            <div style={{ display: "grid", gap: 12, marginTop: 12, maxWidth: 560 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <button type="button" className="button-primary" onClick={() => setScanning(true)}><Camera size={16} /> Scan products</button>
                <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={addOne} onChange={(e) => setAddOne(e.target.checked)} /> Each scan adds 1</label>
              </div>
              {scanning && <BarcodeScanner continuous title="Scan to count" onScan={onScan} onClose={() => setScanning(false)} />}
              {current ? (
                <form onSubmit={saveCurrent} style={{ display: "grid", gap: 8 }}>
                  <strong>{current.name}</strong>
                  <label style={L}>Counted ({current.unitOfMeasure})<input ref={qtyRef} type="number" inputMode="decimal" min="0" step="any" value={qty} onChange={(e) => setQty(e.target.value)} required /></label>
                  <div style={{ display: "flex", gap: 8 }}><button className="button-primary" type="submit">Save count</button><button type="button" className="button-secondary" onClick={() => setCurrent(null)}>Cancel</button></div>
                </form>
              ) : (
                <label style={L}>Or find a product
                  <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Type a name, SKU or barcode" />
                  {matches.map((p) => <button key={p.id} type="button" className="button-secondary" style={{ textAlign: "left" }} onClick={() => { setCurrent(p); setQty(""); setTimeout(() => qtyRef.current?.focus(), 50); }}>{p.name}</button>)}
                </label>
              )}
            </div>
          )}
        </article>
        <article className="panel" style={{ padding: 24 }}>
          <div className="panel-heading"><div><h2>Counted ({open.lines.length})</h2>
            <p>{open.totals.withDifference} with a difference. Gain {money(open.totals.gain)}, loss {money(open.totals.loss)}, net <strong style={{ color: open.totals.net < 0 ? "#b42318" : "#176b4d" }}>{money(open.totals.net)}</strong> at cost.</p></div></div>
          <div className="table-scroll">
            <table>
              <thead><tr><th>Product</th><th>System</th><th>Counted</th><th>Difference</th><th>Value</th>{editable && <th></th>}</tr></thead>
              <tbody>
                {open.lines.length === 0 ? <tr><td colSpan={6} className="empty-row">Nothing counted yet. Scan a product or search above.</td></tr>
                  : open.lines.map((l) => (
                    <tr key={l.productId}>
                      <td><strong>{l.name}</strong>{l.sku ? <div className="customer-secondary-text">{l.sku}</div> : null}</td>
                      <td>{num(l.expected)} {l.unit}</td><td>{num(l.counted)} {l.unit}</td>
                      <td style={{ color: Number(l.variance) < 0 ? "#b42318" : Number(l.variance) > 0 ? "#176b4d" : undefined, fontWeight: 700 }}>{Number(l.variance) > 0 ? "+" : ""}{num(l.variance)}</td>
                      <td>{money(l.varianceValue)}</td>
                      {editable && <td><button type="button" className="button-secondary" onClick={() => removeLine(l)}>Remove</button></td>}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {editable && (
            <div style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
              <button type="button" className="button-primary" disabled={busy || open.lines.length === 0} onClick={() => finish("approve")}>Approve and correct stock</button>
              <button type="button" className="button-secondary" disabled={busy} onClick={() => finish("cancel")}>Cancel stock-take</button>
            </div>
          )}
        </article>
      </section>
    );
  }

  return (
    <section style={{ display: "grid", gap: 16 }}>
      <article className="panel" style={{ padding: 24 }}>
        <div className="panel-heading"><div><h2>Stock-take</h2><p>Count the shelves with your phone, review the differences, then approve to correct the stock. Counts are for the branch you are working in.</p></div></div>
        {manage && (
          <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            <input style={{ flex: "1 1 220px", maxWidth: 360 }} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (optional), e.g. Month-end count" maxLength={120} />
            <button type="button" className="button-primary" disabled={busy} onClick={start}>Start a stock-take</button>
          </div>
        )}
      </article>
      <article className="panel" style={{ padding: 24 }}>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Stock-take</th><th>Started</th><th>Counted</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {loading ? <tr><td colSpan={5} className="empty-row">Loading...</td></tr>
                : list.length === 0 ? <tr><td colSpan={5} className="empty-row">No stock-takes yet. Start one when you are ready to count.</td></tr>
                : list.map((s) => (
                  <tr key={s.id}>
                    <td><strong>{s.name}</strong>{s.createdBy ? <div className="customer-secondary-text">{s.createdBy}</div> : null}</td>
                    <td>{new Date(s.createdAt).toLocaleDateString("en-KE")}</td><td>{s.linesCounted} products</td>
                    <td><span className={s.status === "approved" ? "badge badge-success" : "badge"}>{s.status === "open" ? "In progress" : s.status === "approved" ? "Approved" : "Cancelled"}</span></td>
                    <td><button type="button" className="button-secondary" onClick={() => openIt(s.id)}>{s.status === "open" ? "Continue" : "View"}</button></td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </article>
    </section>
  );
}
