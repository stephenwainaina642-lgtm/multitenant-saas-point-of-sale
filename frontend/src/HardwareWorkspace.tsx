import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import { useNotify } from "./useNotify";
import "./HardwareWorkspace.css";

type Site = { id: string; name: string; address: string | null; contactName: string | null; contactPhone: string | null; creditLimit: string; customerId: string; customerName: string; owed: string; salesCount: number; overLimit: boolean };
type Customer = { id: string; name: string };
type Statement = { site: Site; sales: { receipt: string; date: string; total: string; paid: string; balance: string; status: string }[] };
type Note = { id: string; number: string; deliverTo: string | null; driver: string | null; vehicle: string | null; deliveryCharge: string; status: string; deliveredAt: string | null; receivedBy: string | null; createdAt: string; receipt: string; saleTotal: string; salePaid: string; customerName: string | null; customerPhone: string | null; siteName: string | null; balanceOnDelivery: string; items: { name: string; sku: string | null; quantity: string; unit: string | null; location: string | null }[] };
type SaleHit = { id: string; receipt: string; date: string; total: string; customer: string | null };
type Margin = { family: string; revenue: string; cost: string; profit: string; marginPercent: number; quantity: string };
type Loc = { id: string; name: string; sku: string | null; location: string | null };
type Tab = "sites" | "deliveries" | "profit" | "locations";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Nairobi" });
const qty = (q: string) => String(Number(q));

/** Customer sites with their own credit limit, delivery notes, profit by product family, and shelf or yard locations. */
export default function HardwareWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const shop = sessionStorage.getItem("pos_business_name") || "Business";
  const canCustomers = can("customers.manage"), canDeliver = can("sales.create"), canProducts = can("products.manage");
  const [tab, setTab] = useState<Tab>("sites");
  const [sites, setSites] = useState<Site[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [margins, setMargins] = useState<Margin[]>([]);
  const [locs, setLocs] = useState<Loc[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useNotify(error, message);
  const call = useCallback(<T,>(path: string, method = "GET", body?: unknown) => apiRequest<T>(path, { method: method as "GET", token, businessId, ...(body !== undefined && { body }) }), [token, businessId]);

  // site form
  const [editing, setEditing] = useState<string | null>(null);
  const [sf, setSf] = useState({ customerId: "", name: "", address: "", contactName: "", contactPhone: "", creditLimit: "" });
  const [statement, setStatement] = useState<Statement | null>(null);
  // delivery form
  const [saleQ, setSaleQ] = useState("");
  const [hits, setHits] = useState<SaleHit[]>([]);
  const [saleId, setSaleId] = useState("");
  const [df, setDf] = useState({ deliverTo: "", driver: "", vehicle: "", deliveryCharge: "" });
  const [openNote, setOpenNote] = useState<Note | null>(null);
  const [receivedBy, setReceivedBy] = useState("");
  // profit
  const [from, setFrom] = useState(() => new Date(Date.now() - 29 * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" }));
  const [to, setTo] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" }));
  // locations
  const [locQ, setLocQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [locName, setLocName] = useState("");

  const loadSites = useCallback(async () => {
    const r = await call<Site[]>("/hardware/sites");
    if (r.data) setSites(r.data);
  }, [call]);
  const loadNotes = useCallback(async () => { const r = await call<Note[]>("/hardware/deliveries").catch(() => null); if (r?.data) setNotes(r.data); }, [call]);
  const loadMargins = useCallback(async () => { const r = await call<Margin[]>(`/hardware/margins?from=${from}&to=${to}`).catch(() => null); if (r?.data) setMargins(r.data); }, [call, from, to]);
  const loadLocs = useCallback(async () => { const r = await call<Loc[]>("/hardware/locations").catch(() => null); if (r?.data) setLocs(r.data); }, [call]);

  useEffect(() => {
    void (async () => {
      try {
        await Promise.all([loadSites(), loadNotes(), loadLocs()]);
        const c = await call<Customer[]>("/customers").catch(() => null);
        if (c?.data) setCustomers(c.data);
      } catch (e) { setError(e instanceof Error ? e.message : "Could not load the hardware pack"); }
    })();
  }, [loadSites, loadNotes, loadLocs, call]);
  useEffect(() => { if (tab === "profit") void loadMargins(); }, [tab, loadMargins]);
  useEffect(() => {
    if (tab !== "deliveries") return;
    const t = setTimeout(() => { void call<SaleHit[]>(`/hardware/deliveries/sales?q=${encodeURIComponent(saleQ)}`).then((r) => setHits(r.data ?? [])).catch(() => setHits([])); }, 250);
    return () => clearTimeout(t);
  }, [saleQ, tab, call]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true); setError(""); setMessage("");
    try { await fn(); setMessage(done); } catch (e) { setError(e instanceof Error ? e.message : "That did not work"); } finally { setBusy(false); }
  };

  const saveSite = () => act(async () => {
    const body = { ...sf, creditLimit: sf.creditLimit === "" ? 0 : Number(sf.creditLimit) };
    if (editing) await call(`/hardware/sites/${editing}`, "PUT", body); else await call("/hardware/sites", "POST", body);
    setEditing(null); setSf({ customerId: "", name: "", address: "", contactName: "", contactPhone: "", creditLimit: "" });
    await loadSites();
  }, editing ? "Site saved" : "Site added");

  const editSite = (s: Site) => { setEditing(s.id); setSf({ customerId: s.customerId, name: s.name, address: s.address ?? "", contactName: s.contactName ?? "", contactPhone: s.contactPhone ?? "", creditLimit: Number(s.creditLimit) ? String(Number(s.creditLimit)) : "" }); window.scrollTo({ top: 0, behavior: "smooth" }); };

  const showStatement = (s: Site) => act(async () => { const r = await call<Statement>(`/hardware/sites/${s.id}/statement`); if (r.data) setStatement(r.data); }, "");

  const makeNote = () => act(async () => {
    const r = await call<Note>("/hardware/deliveries", "POST", { saleId, ...df, deliveryCharge: df.deliveryCharge === "" ? 0 : Number(df.deliveryCharge) });
    setSaleId(""); setSaleQ(""); setDf({ deliverTo: "", driver: "", vehicle: "", deliveryCharge: "" });
    await loadNotes();
    if (r.data) setOpenNote(r.data);
  }, "Delivery note made");

  const markDone = () => act(async () => {
    if (!openNote) return;
    const r = await call<Note>(`/hardware/deliveries/${openNote.id}/delivered`, "POST", { receivedBy });
    setReceivedBy(""); if (r.data) setOpenNote(r.data); await loadNotes();
  }, "Marked as delivered");

  const shownLocs = useMemo(() => { const q = locQ.trim().toLowerCase(); return (q ? locs.filter((p) => p.name.toLowerCase().includes(q) || (p.sku ?? "").toLowerCase().includes(q) || (p.location ?? "").toLowerCase().includes(q)) : locs).slice(0, 200); }, [locs, locQ]);
  const saveLocs = (clear: boolean) => act(async () => {
    await call("/hardware/locations", "PUT", { productIds: [...picked], location: clear ? "" : locName });
    setPicked(new Set()); await loadLocs();
  }, clear ? "Locations cleared" : "Locations saved");

  const totals = useMemo(() => margins.reduce((a, m) => ({ rev: a.rev + Number(m.revenue), profit: a.profit + Number(m.profit) }), { rev: 0, profit: 0 }), [margins]);
  const owedAll = sites.reduce((n, s) => n + Number(s.owed), 0);

  return (
    <section className="hw">
      <div className="hw-head"><p>Hardware tools: give each customer's building sites their own credit limit, print delivery notes with a delivery charge and the balance to collect, see profit by product family, and note where each item is kept.</p></div>
      <div className="hw-tabs" role="tablist">
        {([["sites", `Sites (${sites.length})`], ["deliveries", "Delivery notes"], ["profit", "Profit by family"], ["locations", "Locations"]] as [Tab, string][]).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === "sites" && (
        <div className="hw-card">
          {canCustomers && (
            <>
              <h3>{editing ? "Change site" : "Add a site"}</h3>
              <p className="hw-note">A site is one building project of a customer, for example "Kilimani Apartments" for Mwangi Contractors. At the till, choose the customer and then the site. The site's credit limit is checked on every sale. A limit of 0 means no limit.</p>
              <div className="hw-row">
                <label className="hw-field">Customer<select value={sf.customerId} disabled={!!editing} onChange={(e) => setSf({ ...sf, customerId: e.target.value })}><option value="">Choose…</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
                <label className="hw-field">Site name<input value={sf.name} maxLength={150} onChange={(e) => setSf({ ...sf, name: e.target.value })} /></label>
                <label className="hw-field">Address<input value={sf.address} maxLength={300} onChange={(e) => setSf({ ...sf, address: e.target.value })} /></label>
              </div>
              <div className="hw-row">
                <label className="hw-field">Contact person<input value={sf.contactName} maxLength={150} onChange={(e) => setSf({ ...sf, contactName: e.target.value })} /></label>
                <label className="hw-field">Contact phone<input value={sf.contactPhone} maxLength={40} onChange={(e) => setSf({ ...sf, contactPhone: e.target.value })} /></label>
                <label className="hw-field">Credit limit (KSh)<input type="number" min="0" step="1" value={sf.creditLimit} onChange={(e) => setSf({ ...sf, creditLimit: e.target.value })} /></label>
                <button type="button" className="hw-main" disabled={busy || !sf.customerId || !sf.name.trim()} onClick={() => void saveSite()}>{editing ? "Save site" : "Add site"}</button>
                {editing && <button type="button" className="hw-ghost" onClick={() => { setEditing(null); setSf({ customerId: "", name: "", address: "", contactName: "", contactPhone: "", creditLimit: "" }); }}>Cancel</button>}
              </div>
            </>
          )}
          {sites.length === 0 ? <p className="hw-empty">No sites yet.</p> : (
            <>
              <p className="hw-note">Owed across all sites: <strong>{money(owedAll)}</strong></p>
              <div className="hw-scroll"><table className="hw-table">
                <thead><tr><th>Site</th><th>Customer</th><th className="num">Limit</th><th className="num">Owes</th><th></th></tr></thead>
                <tbody>{sites.map((s) => (
                  <tr key={s.id}>
                    <td>{s.name}<small>{[s.address, s.contactName, s.contactPhone].filter(Boolean).join(" · ")}</small></td>
                    <td>{s.customerName}</td>
                    <td className="num">{Number(s.creditLimit) ? money(s.creditLimit) : "No limit"}</td>
                    <td className={`num${s.overLimit ? " hw-over" : ""}`}>{money(s.owed)}{s.overLimit ? " (over limit)" : ""}<small>{s.salesCount} sale{s.salesCount === 1 ? "" : "s"}</small></td>
                    <td className="hw-act">
                      <button type="button" className="hw-ghost" onClick={() => void showStatement(s)}>Statement</button>
                      {canCustomers && <button type="button" className="hw-ghost" onClick={() => editSite(s)}>Change</button>}
                      {canCustomers && <button type="button" className="hw-ghost" onClick={() => { if (window.confirm(`Archive the site "${s.name}"? Its past sales stay on record.`)) void act(async () => { await call(`/hardware/sites/${s.id}`, "DELETE"); await loadSites(); }, "Site archived"); }}>Archive</button>}
                    </td>
                  </tr>
                ))}</tbody>
              </table></div>
            </>
          )}
        </div>
      )}

      {tab === "deliveries" && (
        <div className="hw-card">
          {canDeliver && (
            <>
              <h3>New delivery note</h3>
              <p className="hw-note">Pick a completed sale. The note lists what is going out, the delivery charge, and the balance to collect on delivery.</p>
              <label className="hw-field">Find the sale (receipt number or customer)<input type="search" value={saleQ} onChange={(e) => { setSaleQ(e.target.value); setSaleId(""); }} placeholder="Search…" /></label>
              {hits.length > 0 && !saleId && (
                <div className="hw-scroll"><table className="hw-table"><tbody>{hits.map((h) => (
                  <tr key={h.id}><td>{h.receipt}<small>{day(h.date)}</small></td><td>{h.customer ?? "Walk-in"}</td><td className="num">{money(h.total)}</td><td className="hw-act"><button type="button" className="hw-ghost" onClick={() => { setSaleId(h.id); setSaleQ(h.receipt); }}>Choose</button></td></tr>
                ))}</tbody></table></div>
              )}
              {saleId && (
                <div className="hw-row">
                  <label className="hw-field">Deliver to<input value={df.deliverTo} maxLength={300} onChange={(e) => setDf({ ...df, deliverTo: e.target.value })} /></label>
                  <label className="hw-field">Driver<input value={df.driver} maxLength={150} onChange={(e) => setDf({ ...df, driver: e.target.value })} /></label>
                  <label className="hw-field">Vehicle<input value={df.vehicle} maxLength={60} onChange={(e) => setDf({ ...df, vehicle: e.target.value })} /></label>
                  <label className="hw-field">Delivery charge (KSh)<input type="number" min="0" step="1" value={df.deliveryCharge} onChange={(e) => setDf({ ...df, deliveryCharge: e.target.value })} /></label>
                  <button type="button" className="hw-main" disabled={busy} onClick={() => void makeNote()}>Make delivery note</button>
                </div>
              )}
            </>
          )}
          {notes.length === 0 ? <p className="hw-empty">No delivery notes yet.</p> : (
            <div className="hw-scroll"><table className="hw-table">
              <thead><tr><th>Note</th><th>Customer</th><th className="num">Collect on delivery</th><th>Status</th><th></th></tr></thead>
              <tbody>{notes.map((n) => (
                <tr key={n.id}>
                  <td>{n.number}<small>{day(n.createdAt)} · sale {n.receipt}</small></td>
                  <td>{n.customerName ?? "Walk-in"}<small>{n.siteName ?? n.deliverTo ?? ""}</small></td>
                  <td className="num">{money(n.balanceOnDelivery)}</td>
                  <td><span className={`hw-pill${n.status === "delivered" ? " ok" : ""}`}>{n.status === "delivered" ? "Delivered" : "Pending"}</span></td>
                  <td className="hw-act"><button type="button" className="hw-ghost" onClick={() => setOpenNote(n)}>Open</button></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      )}

      {tab === "profit" && (
        <div className="hw-card">
          <div className="hw-row">
            <label className="hw-field">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="hw-field">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
          <p className="hw-note">Profit is the selling price minus the buying price recorded at the time of each sale. Products with no category are grouped together, so give your products categories (cement, paint, plumbing) to see the families.</p>
          {margins.length === 0 ? <p className="hw-empty">No sales in this period.</p> : (
            <div className="hw-scroll"><table className="hw-table">
              <thead><tr><th>Family</th><th className="num">Sales</th><th className="num">Cost</th><th className="num">Profit</th><th className="num">Margin</th></tr></thead>
              <tbody>
                {margins.map((m) => <tr key={m.family}><td>{m.family}</td><td className="num">{money(m.revenue)}</td><td className="num">{money(m.cost)}</td><td className="num">{money(m.profit)}</td><td className={`num${m.marginPercent < 10 ? " hw-over" : ""}`}>{m.marginPercent}%</td></tr>)}
                <tr><th>Total</th><th className="num">{money(totals.rev)}</th><th className="num">{money(totals.rev - totals.profit)}</th><th className="num">{money(totals.profit)}</th><th className="num">{totals.rev > 0 ? Math.round((totals.profit / totals.rev) * 1000) / 10 : 0}%</th></tr>
              </tbody>
            </table></div>
          )}
        </div>
      )}

      {tab === "locations" && (
        <div className="hw-card">
          <p className="hw-note">Note where each item is kept, for example "Yard A", "Shelf 3" or "Store 2". It prints on delivery notes so the loaders know where to look. Tick products, type a location and save.</p>
          <input type="search" placeholder="Search products or locations…" value={locQ} onChange={(e) => setLocQ(e.target.value)} />
          {canProducts && (
            <div className="hw-row">
              <label className="hw-field">Location for {picked.size} ticked<input value={locName} maxLength={60} onChange={(e) => setLocName(e.target.value)} /></label>
              <button type="button" className="hw-main small" disabled={busy || !picked.size || !locName.trim()} onClick={() => void saveLocs(false)}>Save location</button>
              <button type="button" className="hw-ghost" disabled={busy || !picked.size} onClick={() => void saveLocs(true)}>Clear location</button>
              <button type="button" className="hw-ghost" onClick={() => setPicked(new Set(shownLocs.map((p) => p.id)))}>Tick shown</button>
              <button type="button" className="hw-ghost" onClick={() => setPicked(new Set())}>Untick all</button>
            </div>
          )}
          <div className="hw-scroll"><table className="hw-table">
            <tbody>{shownLocs.map((p) => (
              <tr key={p.id}>
                <td style={{ width: 34 }}>{canProducts && <input type="checkbox" aria-label={`Tick ${p.name}`} checked={picked.has(p.id)} onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; })} />}</td>
                <td>{p.name}<small>{p.sku ?? ""}</small></td>
                <td>{p.location ?? <span className="hw-note">Not set</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      )}

      {statement && (
        <div className="hw-modal" role="dialog" aria-modal="true" aria-label={`Statement for ${statement.site.name}`}>
          <div className="hw-sheet">
            <div className="hw-sheet-head hw-no-print"><h3>{statement.site.name}</h3><div><button type="button" className="hw-ghost" onClick={() => window.print()}>Print</button><button type="button" className="hw-ghost" onClick={() => setStatement(null)}>Close</button></div></div>
            <div className="hw-doc">
              <h2 className="hw-only-print">{shop}</h2>
              <p className="hw-note">Site statement: <strong>{statement.site.name}</strong> for {statement.site.customerName}. Owes {money(statement.site.owed)}{Number(statement.site.creditLimit) ? ` of a ${money(statement.site.creditLimit)} limit` : ""}.</p>
              <div className="hw-scroll"><table className="hw-table">
                <thead><tr><th>Date</th><th>Receipt</th><th className="num">Total</th><th className="num">Paid</th><th className="num">Balance</th></tr></thead>
                <tbody>{statement.sales.map((r) => <tr key={r.receipt}><td>{day(r.date)}</td><td>{r.receipt}{r.status !== "completed" ? ` (${r.status})` : ""}</td><td className="num">{money(r.total)}</td><td className="num">{money(r.paid)}</td><td className="num">{money(r.balance)}</td></tr>)}</tbody>
              </table></div>
            </div>
          </div>
        </div>
      )}

      {openNote && (
        <div className="hw-modal" role="dialog" aria-modal="true" aria-label={`Delivery note ${openNote.number}`}>
          <div className="hw-sheet">
            <div className="hw-sheet-head hw-no-print"><h3>{openNote.number}</h3><div><button type="button" className="hw-ghost" onClick={() => window.print()}>Print</button><button type="button" className="hw-ghost" onClick={() => setOpenNote(null)}>Close</button></div></div>
            <div className="hw-doc">
              <h2>{shop}</h2>
              <p className="hw-note"><strong>DELIVERY NOTE {openNote.number}</strong> · {day(openNote.createdAt)} · sale {openNote.receipt}</p>
              <div className="meta">
                <div><strong>Customer:</strong> {openNote.customerName ?? "Walk-in"}{openNote.customerPhone ? ` (${openNote.customerPhone})` : ""}</div>
                {openNote.siteName && <div><strong>Site:</strong> {openNote.siteName}</div>}
                <div><strong>Deliver to:</strong> {openNote.deliverTo ?? "—"}</div>
                <div><strong>Driver:</strong> {openNote.driver ?? "—"}</div>
                <div><strong>Vehicle:</strong> {openNote.vehicle ?? "—"}</div>
              </div>
              <div className="hw-scroll"><table className="hw-table">
                <thead><tr><th>Item</th><th className="num">Quantity</th><th>Where to find it</th></tr></thead>
                <tbody>{openNote.items.map((i, k) => <tr key={k}><td>{i.name}<small>{i.sku ?? ""}</small></td><td className="num">{qty(i.quantity)} {i.unit && i.unit !== "piece" ? i.unit : ""}</td><td>{i.location ?? ""}</td></tr>)}</tbody>
              </table></div>
              <div className="totals">
                <div><span>Sale total</span><span>{money(openNote.saleTotal)}</span></div>
                <div><span>Already paid</span><span>{money(openNote.salePaid)}</span></div>
                {Number(openNote.deliveryCharge) > 0 && <div><span>Delivery charge</span><span>{money(openNote.deliveryCharge)}</span></div>}
                <div className="big"><span>{openNote.status === "delivered" ? "Balance left" : "Collect on delivery"}</span><span>{money(openNote.balanceOnDelivery)}</span></div>
              </div>
              <div className="sign"><div>Delivered by (driver)</div><div>Received by{openNote.receivedBy ? `: ${openNote.receivedBy}` : " (name and signature)"}</div></div>
            </div>
            {openNote.status === "pending" && canDeliver && (
              <div className="hw-row hw-no-print">
                <label className="hw-field">Received by<input value={receivedBy} maxLength={150} onChange={(e) => setReceivedBy(e.target.value)} placeholder="Name of the person at the site" /></label>
                <button type="button" className="hw-main" disabled={busy || !receivedBy.trim()} onClick={() => void markDone()}>Mark delivered</button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
