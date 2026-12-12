import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import { useNotify } from "./useNotify";
import "./LiquorWorkspace.css";

type Settings = { ageCheck: boolean; minAge: number; licenceNumber: string | null; licenceExpiry: string | null; licenceDaysLeft: number | null; hoursMode: string; openTime: string; closeTime: string; insideHours: boolean };
type Item = { id: string; name: string; sku: string | null; category: string | null; price: string; isAlcohol: boolean };
type Link = { id: string; bottleId: string; bottleName: string; bottleStock: string; totId: string; totName: string; totPrice: string; totStock: string; totsPerBottle: number };
type Report = Link & { openedBottles: number; openedTots: number; sold: string; onCounter: string; unaccounted: string; unaccountedValue: string };
type Empty = { id: string; name: string; depositAmount: string; stock: number; heldValue: string };
type Move = { name: string; kind: string; change: number; note: string | null; at: string; by: string | null };
type Tab = "rules" | "items" | "tots" | "empties";
const KIND: Record<string, string> = { customer_return: "Returned by a customer", supplier_return: "Sent to the distributor", adjustment: "Correction" };

/** Age check, licence and selling hours, alcohol items, and tots poured from an open bottle. */
export default function LiquorWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const canSettings = can("settings.manage"), canProducts = can("products.manage"), canOpen = can("inventory.adjust");
  const [tab, setTab] = useState<Tab>("rules");
  const [s, setS] = useState<Settings | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [links, setLinks] = useState<Report[]>([]);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bottle, setBottle] = useState("");
  const [tot, setTot] = useState("");
  const [per, setPer] = useState("30");
  const [empties, setEmpties] = useState<Empty[]>([]);
  const [moves, setMoves] = useState<Move[]>([]);
  const [ef, setEf] = useState({ name: "", deposit: "" });
  const [editEmpty, setEditEmpty] = useState<string | null>(null);
  const [mv, setMv] = useState({ id: "", kind: "supplier_return", qty: "", note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const call = useCallback(<T,>(path: string, method = "GET", body?: unknown) => apiRequest<T>(path, { method: method as "GET", token, businessId, ...(body !== undefined && { body }) }), [token, businessId]);

  const load = useCallback(async () => {
    try {
      const [a, b, c, d, m] = await Promise.all([call<Settings>("/liquor/settings"), call<Item[]>("/liquor/products").catch(() => null), call<Report[]>("/liquor/tots/report").catch(() => null), call<Empty[]>("/liquor/empties").catch(() => null), call<Move[]>("/liquor/empties/movements").catch(() => null)]);
      if (d?.data) setEmpties(d.data);
      if (m?.data) setMoves(m.data);
      if (a.data) setS(a.data);
      if (b?.data) setItems(b.data);
      if (c?.data) setLinks(c.data);
      setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load the wines & spirits rules"); }
  }, [call]);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); setMessage(ok); setError(""); await load(); } catch (e) { setError(e instanceof Error ? e.message : "That did not work"); } finally { setBusy(false); }
  };

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((i) => !q || i.name.toLowerCase().includes(q) || (i.category ?? "").toLowerCase().includes(q) || (i.sku ?? "").toLowerCase().includes(q)).slice(0, 100);
  }, [items, search]);
  const alcoholItems = items.filter((i) => i.isAlcohol);
  const [draft, setDraft] = useState<Partial<Settings>>({});
  const val = <K extends keyof Settings>(k: K) => (draft[k] !== undefined ? draft[k] : s?.[k]) as Settings[K];

  if (!s) return <p className="lq-empty">Loading…</p>;
  const lic = s.licenceDaysLeft;
  return (
    <section className="lq">
      <header className="lq-head"><p>Rules for selling alcohol: an age check on every sale, your licence and selling hours, and tots poured from an open bottle. Confirm the legal age and hours with your county; they can change.</p></header>
      <div className="lq-tabs" role="tablist">
        {([["rules", "Rules"], ["items", `Alcohol items (${alcoholItems.length})`], ["tots", "Tots"], ["empties", "Empties"]] as [Tab, string][]).map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{label}</button>)}
      </div>

      {tab === "rules" && (
        <div className="lq-card">
          {lic !== null && lic <= 30 && <p className={lic < 0 ? "lq-bad" : "lq-warn"}>{lic < 0 ? "Your licence has expired." : `Your licence expires in ${lic} day${lic === 1 ? "" : "s"}.`} Renew it with your county.</p>}
          <h3>Age check</h3>
          <label className="lq-check"><input type="checkbox" disabled={!canSettings} checked={val("ageCheck")} onChange={(e) => setDraft({ ...draft, ageCheck: e.target.checked })} /> Ask the cashier to confirm the customer's age on every sale with alcohol, and record it</label>
          <label className="lq-field">Minimum age<input type="number" min={16} max={30} disabled={!canSettings} value={val("minAge")} onChange={(e) => setDraft({ ...draft, minAge: Number(e.target.value) })} /></label>
          <h3>Selling hours</h3>
          <div className="lq-row">
            <label className="lq-field">When outside the hours<select disabled={!canSettings} value={val("hoursMode")} onChange={(e) => setDraft({ ...draft, hoursMode: e.target.value })}><option value="off">Do nothing</option><option value="warn">Warn the cashier</option><option value="block">Stop the sale (managers can override)</option></select></label>
            <label className="lq-field">Open<input type="time" disabled={!canSettings} value={val("openTime")} onChange={(e) => setDraft({ ...draft, openTime: e.target.value })} /></label>
            <label className="lq-field">Close<input type="time" disabled={!canSettings} value={val("closeTime")} onChange={(e) => setDraft({ ...draft, closeTime: e.target.value })} /></label>
          </div>
          <p className="lq-note">Right now you are {s.insideHours ? "inside" : "outside"} the selling hours. A closing time earlier than the opening time means after midnight.</p>
          <h3>Licence</h3>
          <div className="lq-row">
            <label className="lq-field">Licence number<input disabled={!canSettings} value={val("licenceNumber") ?? ""} maxLength={60} onChange={(e) => setDraft({ ...draft, licenceNumber: e.target.value })} /></label>
            <label className="lq-field">Expires on<input type="date" disabled={!canSettings} value={val("licenceExpiry") ?? ""} onChange={(e) => setDraft({ ...draft, licenceExpiry: e.target.value })} /></label>
          </div>
          {canSettings && <div className="lq-row"><button type="button" className="lq-main" disabled={busy || !Object.keys(draft).length} onClick={() => void act(async () => { await call("/liquor/settings", "PUT", draft); setDraft({}); }, "Rules saved")}>Save rules</button></div>}
        </div>
      )}

      {tab === "items" && (
        <div className="lq-card">
          <p className="lq-note">Tick the products that are alcohol. The till asks for the age check whenever one is on a sale.</p>
          <input type="search" placeholder="Search by name, category or SKU" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="lq-scroll"><table className="lq-table">
            <thead><tr><th /><th>Product</th><th>Category</th><th className="num">Price</th></tr></thead>
            <tbody>{shown.map((i) => (
              <tr key={i.id}>
                <td><input type="checkbox" aria-label={`Select ${i.name}`} checked={picked.has(i.id)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(i.id); else n.delete(i.id); setPicked(n); }} /></td>
                <td>{i.name}{i.isAlcohol && <span className="lq-tag">Alcohol</span>}</td><td>{i.category ?? "–"}</td><td className="num">{money(i.price)}</td>
              </tr>
            ))}</tbody>
          </table></div>
          {canProducts && (
            <div className="lq-row">
              <button type="button" className="lq-main" disabled={busy || !picked.size} onClick={() => void act(async () => { await call("/liquor/products", "PUT", { productIds: [...picked], isAlcohol: true }); setPicked(new Set()); }, "Marked as alcohol")}>Mark {picked.size || ""} as alcohol</button>
              <button type="button" className="lq-ghost" disabled={busy || !picked.size} onClick={() => void act(async () => { await call("/liquor/products", "PUT", { productIds: [...picked], isAlcohol: false }); setPicked(new Set()); }, "Marked as not alcohol")}>Not alcohol</button>
            </div>
          )}
        </div>
      )}

      {tab === "tots" && (
        <div className="lq-card">
          <p className="lq-note">Link a bottle to the tot you sell from it, for example a 750 ml whisky and a 25 ml whisky tot (30 tots). Create the tot as its own product with its own price. Opening a bottle moves it from bottle stock into tot stock, and the report shows any tots poured but never sold.</p>
          {canProducts && (
            <div className="lq-row">
              <label className="lq-field">Bottle product<select value={bottle} onChange={(e) => setBottle(e.target.value)}><option value="">Choose…</option>{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
              <label className="lq-field">Tot product<select value={tot} onChange={(e) => setTot(e.target.value)}><option value="">Choose…</option>{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
              <label className="lq-field">Tots in a bottle<input type="number" min={2} max={500} value={per} onChange={(e) => setPer(e.target.value)} /></label>
              <button type="button" className="lq-main" disabled={busy || !bottle || !tot} onClick={() => void act(async () => { await call("/liquor/tots", "POST", { bottleProductId: bottle, totProductId: tot, totsPerBottle: Number(per) }); setBottle(""); setTot(""); }, "Linked")}>Link</button>
            </div>
          )}
          {!links.length ? <p className="lq-empty">No bottles linked yet.</p> : (
            <div className="lq-scroll"><table className="lq-table">
              <thead><tr><th>Bottle</th><th className="num">Bottles in stock</th><th className="num">Tots on counter</th><th className="num">Tots opened</th><th className="num">Tots sold</th><th className="num">Not accounted for</th><th /></tr></thead>
              <tbody>{links.map((l) => {
                const missing = Number(l.unaccounted);
                return (
                  <tr key={l.id} className={missing > 0 ? "late" : ""}>
                    <td>{l.bottleName}<small>{l.totsPerBottle} × {l.totName}</small></td>
                    <td className="num">{Number(l.bottleStock)}</td><td className="num">{Number(l.totStock)}</td>
                    <td className="num">{l.openedTots}</td><td className="num">{Number(l.sold)}</td>
                    <td className="num">{missing === 0 ? "None" : `${missing} tots · ${money(l.unaccountedValue)}`}</td>
                    <td className="lq-act">
                      {canOpen && <button type="button" className="lq-main small" disabled={busy || Number(l.bottleStock) < 1} onClick={() => { const n = window.prompt(`How many bottles of ${l.bottleName} are you opening?`, "1"); if (n !== null) void act(() => call(`/liquor/tots/${l.id}/open`, "POST", { bottles: Number(n) }), `Opened ${n}`); }}>Open bottle</button>}
                      {canProducts && <button type="button" className="lq-ghost" disabled={busy} onClick={() => { if (window.confirm("Unlink this bottle from its tot? Stock stays as it is.")) void act(() => call(`/liquor/tots/${l.id}`, "DELETE"), "Unlinked"); }}>Unlink</button>}
                    </td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          )}
        </div>
      )}
      {tab === "empties" && (
        <div className="lq-card">
          <p className="lq-note">Crates and bottles that customers bring back for their deposit. Set each kind with its deposit. At the till, choose "Empties returned" and the deposit comes off the sale. Here you see how many empties you hold and send them back to the distributor.</p>
          {canProducts && (
            <div className="lq-row">
              <label className="lq-field">Name<input value={ef.name} maxLength={120} placeholder="Beer crate, Bottle…" onChange={(e) => setEf({ ...ef, name: e.target.value })} /></label>
              <label className="lq-field">Deposit (KSh)<input type="number" min={0} step="1" value={ef.deposit} onChange={(e) => setEf({ ...ef, deposit: e.target.value })} /></label>
              <button type="button" className="lq-main" disabled={busy || !ef.name.trim() || ef.deposit === ""} onClick={() => void act(async () => {
                if (editEmpty) await call(`/liquor/empties/${editEmpty}`, "PUT", { name: ef.name, depositAmount: Number(ef.deposit) }); else await call("/liquor/empties", "POST", { name: ef.name, depositAmount: Number(ef.deposit) });
                setEditEmpty(null); setEf({ name: "", deposit: "" });
              }, editEmpty ? "Saved" : "Added")}>{editEmpty ? "Save" : "Add empties"}</button>
              {editEmpty && <button type="button" className="lq-ghost" onClick={() => { setEditEmpty(null); setEf({ name: "", deposit: "" }); }}>Cancel</button>}
            </div>
          )}
          {!empties.length ? <p className="lq-empty">No empties set up yet.</p> : (
            <div className="lq-scroll"><table className="lq-table">
              <thead><tr><th>Empties</th><th className="num">Deposit</th><th className="num">In stock</th><th className="num">Worth in deposits</th><th /></tr></thead>
              <tbody>{empties.map((e) => (
                <tr key={e.id}><td>{e.name}</td><td className="num">{money(e.depositAmount)}</td><td className="num">{e.stock}</td><td className="num">{money(e.heldValue)}</td>
                  <td className="lq-act">
                    {canProducts && <button type="button" className="lq-ghost" onClick={() => { setEditEmpty(e.id); setEf({ name: e.name, deposit: String(Number(e.depositAmount)) }); }}>Change</button>}
                    {canProducts && <button type="button" className="lq-ghost" disabled={busy} onClick={() => { if (window.confirm(`Remove ${e.name}? Past records stay.`)) void act(() => call(`/liquor/empties/${e.id}`, "DELETE"), "Removed"); }}>Remove</button>}
                  </td></tr>
              ))}</tbody>
              <tfoot><tr><th>Total</th><th /><th className="num">{empties.reduce((n, e) => n + e.stock, 0)}</th><th className="num">{money(empties.reduce((n, e) => n + Number(e.heldValue), 0))}</th><th /></tr></tfoot>
            </table></div>
          )}
          {canOpen && empties.length > 0 && (
            <>
              <h3>Record a movement</h3>
              <div className="lq-row">
                <label className="lq-field">Empties<select value={mv.id} onChange={(e) => setMv({ ...mv, id: e.target.value })}><option value="">Choose…</option>{empties.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>
                <label className="lq-field">What happened<select value={mv.kind} onChange={(e) => setMv({ ...mv, kind: e.target.value })}><option value="supplier_return">Sent to the distributor</option><option value="customer_return">Returned by a customer</option><option value="adjustment">Correction (use minus for lost or broken)</option></select></label>
                <label className="lq-field">How many<input type="number" step="1" value={mv.qty} onChange={(e) => setMv({ ...mv, qty: e.target.value })} /></label>
                <label className="lq-field">Note<input value={mv.note} maxLength={200} onChange={(e) => setMv({ ...mv, note: e.target.value })} /></label>
                <button type="button" className="lq-main" disabled={busy || !mv.id || !mv.qty} onClick={() => void act(async () => { await call(`/liquor/empties/${mv.id}/move`, "POST", { kind: mv.kind, quantity: Number(mv.qty), note: mv.note }); setMv({ ...mv, qty: "", note: "" }); }, "Recorded")}>Record</button>
              </div>
            </>
          )}
          {moves.length > 0 && (
            <>
              <h3>Recent movements</h3>
              <div className="lq-scroll"><table className="lq-table"><tbody>{moves.slice(0, 20).map((m, i) => (
                <tr key={i}><td>{m.name}<small>{new Date(m.at).toLocaleString("en-KE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Nairobi" })}{m.by ? ` · ${m.by}` : ""}</small></td><td>{KIND[m.kind] ?? m.kind}{m.note ? <small>{m.note}</small> : null}</td><td className="num">{m.change > 0 ? `+${m.change}` : m.change}</td></tr>
              ))}</tbody></table></div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
