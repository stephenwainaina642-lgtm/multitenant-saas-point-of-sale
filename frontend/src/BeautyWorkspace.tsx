import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import { useNotify } from "./useNotify";
import { whatsappNumber } from "./CreditWorkspace";
import "./BeautyWorkspace.css";

type Stylist = { id: string; name: string; phone: string | null; serviceCommissionPercent: number; productCommissionPercent: number };
type Service = { id: string; name: string; price: string; durationMinutes: number; category: string | null };
type Appt = { id: string; clientName: string; clientPhone: string | null; startsAt: string; durationMinutes: number; status: string; notes: string | null; stylistId: string | null; stylistName: string | null; serviceName: string | null };
type Comm = { id: string; name: string; serviceCommissionPercent: number; productCommissionPercent: number; clients: number; services: string; products: string; commission: string; tips: string; payable: string };
type Overview = { days: number; lapsed: { id: string; name: string; phone: string | null; lastVisit: string; visits: number }[]; birthdays: { id: string; name: string; phone: string | null; birthday: string; inDays: number }[] };
type Profile = { name: string; phone: string | null; allergyNote: string | null; preferences: string | null; birthday: string | null; visits: number; spent: string; lastVisit: string | null };
type Customer = { id: string; name: string };
type Prod = { id: string; name: string; isService?: boolean };
type Tab = "today" | "stylists" | "services" | "commission" | "clients";

const nairobiDay = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Nairobi" });
const dmy = (iso: string) => new Date(iso).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Nairobi" });
const STATUS: Record<string, string> = { booked: "Booked", arrived: "Arrived", done: "Done", no_show: "No-show", cancelled: "Cancelled" };

/** Services, stylists and commission, appointments, and client notes for salons, barbers and spas. */
export default function BeautyWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const shop = sessionStorage.getItem("pos_business_name") || "Business";
  const canSettings = can("settings.manage"), canProducts = can("products.manage"), canCustomers = can("customers.manage"), canReports = can("reports.view");
  const [tab, setTab] = useState<Tab>("today");
  const [stylists, setStylists] = useState<Stylist[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [appts, setAppts] = useState<Appt[]>([]);
  const [comm, setComm] = useState<Comm[]>([]);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Prod[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useNotify(error, message);
  const call = useCallback(<T,>(path: string, method = "GET", body?: unknown) => apiRequest<T>(path, { method: method as "GET", token, businessId, ...(body !== undefined && { body }) }), [token, businessId]);

  const [day, setDay] = useState(nairobiDay());
  const blankAppt = { clientName: "", clientPhone: "", customerId: "", stylistId: "", serviceId: "", time: "10:00", notes: "" };
  const [af, setAf] = useState(blankAppt);
  const blankStylist = { name: "", phone: "", serviceCommissionPercent: "40", productCommissionPercent: "10" };
  const [sf, setSf] = useState(blankStylist);
  const [editStylist, setEditStylist] = useState<string | null>(null);
  const blankService = { name: "", price: "", durationMinutes: "30", category: "" };
  const [vf, setVf] = useState(blankService);
  const [editService, setEditService] = useState<string | null>(null);
  const [markQ, setMarkQ] = useState("");
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [from, setFrom] = useState(nairobiDay(new Date(Date.now() - 6 * 86_400_000)));
  const [to, setTo] = useState(nairobiDay());
  const [lapseDays, setLapseDays] = useState("60");
  const [clientId, setClientId] = useState("");
  const [profile, setProfile] = useState<Profile | null>(null);
  const [pf, setPf] = useState({ allergyNote: "", preferences: "", birthday: "" });

  const loadStylists = useCallback(async () => { const r = await call<Stylist[]>("/beauty/stylists"); if (r.data) setStylists(r.data); }, [call]);
  const loadServices = useCallback(async () => { const r = await call<Service[]>("/beauty/services"); if (r.data) setServices(r.data); }, [call]);
  const loadAppts = useCallback(async () => { const r = await call<Appt[]>(`/beauty/appointments?day=${day}`).catch(() => null); if (r?.data) setAppts(r.data); }, [call, day]);
  const loadComm = useCallback(async () => { const r = await call<{ stylists: Comm[] }>(`/beauty/commission?from=${from}&to=${to}`).catch(() => null); if (r?.data) setComm(r.data.stylists); }, [call, from, to]);
  const loadOverview = useCallback(async () => { const r = await call<Overview>(`/beauty/clients?days=${lapseDays}`).catch(() => null); if (r?.data) setOverview(r.data); }, [call, lapseDays]);

  useEffect(() => {
    void (async () => {
      try {
        await Promise.all([loadStylists(), loadServices()]);
        const c = await call<Customer[]>("/customers").catch(() => null); if (c?.data) setCustomers(c.data);
        const p = await call<Prod[]>("/products").catch(() => null); if (p?.data) setProducts(p.data);
      } catch (e) { setError(e instanceof Error ? e.message : "Could not load the beauty pack"); }
    })();
  }, [loadStylists, loadServices, call]);
  useEffect(() => { if (tab === "today") void loadAppts(); }, [tab, loadAppts]);
  useEffect(() => { if (tab === "commission" && canReports) void loadComm(); }, [tab, loadComm, canReports]);
  useEffect(() => { if (tab === "clients") void loadOverview(); }, [tab, loadOverview]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true); setError(""); setMessage("");
    try { await fn(); if (done) setMessage(done); } catch (e) { setError(e instanceof Error ? e.message : "That did not work"); } finally { setBusy(false); }
  };

  const book = () => act(async () => {
    await call("/beauty/appointments", "POST", { clientName: af.clientName, clientPhone: af.clientPhone, customerId: af.customerId || undefined, stylistId: af.stylistId || undefined, serviceId: af.serviceId || undefined, startsAt: `${day}T${af.time}:00+03:00`, notes: af.notes });
    setAf({ ...blankAppt, time: af.time }); await loadAppts();
  }, "Booked");
  const setStatus = (a: Appt, status: string) => act(async () => { await call(`/beauty/appointments/${a.id}`, "PUT", { status }); await loadAppts(); }, "");
  const reminder = (a: Appt) => {
    const n = whatsappNumber(a.clientPhone);
    if (!n) return null;
    const when = `${new Date(a.startsAt).toLocaleDateString("en-KE", { weekday: "long", day: "numeric", month: "long", timeZone: "Africa/Nairobi" })} at ${hhmm(a.startsAt)}`;
    const text = `Hello ${a.clientName.split(" ")[0]}, this is a reminder of your appointment at ${shop}${a.serviceName ? ` for ${a.serviceName}` : ""} on ${when}. Please reply to confirm. Thank you!`;
    return `https://wa.me/${n}?text=${encodeURIComponent(text)}`;
  };

  const saveStylist = () => act(async () => {
    const body = { name: sf.name, phone: sf.phone, serviceCommissionPercent: Number(sf.serviceCommissionPercent), productCommissionPercent: Number(sf.productCommissionPercent) };
    if (editStylist) await call(`/beauty/stylists/${editStylist}`, "PUT", body); else await call("/beauty/stylists", "POST", body);
    setEditStylist(null); setSf(blankStylist); await loadStylists();
  }, editStylist ? "Stylist saved" : "Stylist added");

  const saveService = () => act(async () => {
    const body = { name: vf.name, price: Number(vf.price), durationMinutes: Number(vf.durationMinutes), category: vf.category };
    if (editService) await call(`/beauty/services/${editService}`, "PUT", body); else await call("/beauty/services", "POST", body);
    setEditService(null); setVf(blankService); await loadServices();
    const p = await call<Prod[]>("/products").catch(() => null); if (p?.data) setProducts(p.data);
  }, editService ? "Service saved" : "Service added");

  const markServices = () => act(async () => {
    await call("/beauty/services/mark", "POST", { productIds: [...marked], durationMinutes: 30 });
    setMarked(new Set()); await loadServices();
    const p = await call<Prod[]>("/products").catch(() => null); if (p?.data) setProducts(p.data);
  }, "Turned into services (30 minutes each). Change the time on each one if needed.");

  const openClient = (id: string) => act(async () => {
    setClientId(id);
    if (!id) { setProfile(null); return; }
    const r = await call<Profile>(`/beauty/clients/${id}`);
    if (r.data) { setProfile(r.data); setPf({ allergyNote: r.data.allergyNote ?? "", preferences: r.data.preferences ?? "", birthday: r.data.birthday ?? "" }); }
  }, "");
  const saveProfile = () => act(async () => { const r = await call<Profile>(`/beauty/clients/${clientId}`, "PUT", pf); if (r.data) setProfile(r.data); }, "Client notes saved");

  const candidates = useMemo(() => { const q = markQ.trim().toLowerCase(); return products.filter((p) => !p.isService && (!q || p.name.toLowerCase().includes(q))).slice(0, 60); }, [products, markQ]);
  const wa = (phone: string | null, text: string) => { const n = whatsappNumber(phone); return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : null; };

  return (
    <section className="bt">
      <div className="bt-head"><p>Beauty tools: book appointments by stylist, record who served each client, see each stylist's commission and tips, and keep client notes. At the till, choose the stylist before you take payment.</p></div>
      <div className="bt-tabs" role="tablist">
        {([["today", "Appointments"], ["stylists", `Stylists (${stylists.length})`], ["services", `Services (${services.length})`], ["commission", "Commission"], ["clients", "Clients"]] as [Tab, string][]).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === "today" && (
        <div className="bt-card">
          <div className="bt-row">
            <label className="bt-field">Day<input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></label>
            <button type="button" className="bt-ghost" onClick={() => setDay(nairobiDay())}>Today</button>
          </div>
          <h3>Book a client on {dmy(`${day}T12:00:00+03:00`)}</h3>
          <div className="bt-row">
            <label className="bt-field">Client name<input value={af.clientName} maxLength={120} onChange={(e) => setAf({ ...af, clientName: e.target.value })} /></label>
            <label className="bt-field">Phone<input value={af.clientPhone} maxLength={40} onChange={(e) => setAf({ ...af, clientPhone: e.target.value })} /></label>
            <label className="bt-field">Existing client<select value={af.customerId} onChange={(e) => { const c = customers.find((x) => x.id === e.target.value); setAf({ ...af, customerId: e.target.value, clientName: c && !af.clientName ? c.name : af.clientName }); }}><option value="">None</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          </div>
          <div className="bt-row">
            <label className="bt-field">Stylist<select value={af.stylistId} onChange={(e) => setAf({ ...af, stylistId: e.target.value })}><option value="">Any</option>{stylists.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            <label className="bt-field">Service<select value={af.serviceId} onChange={(e) => setAf({ ...af, serviceId: e.target.value })}><option value="">Not chosen</option>{services.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.durationMinutes} min)</option>)}</select></label>
            <label className="bt-field">Time<input type="time" value={af.time} onChange={(e) => setAf({ ...af, time: e.target.value })} /></label>
            <label className="bt-field">Note<input value={af.notes} maxLength={300} onChange={(e) => setAf({ ...af, notes: e.target.value })} /></label>
            <button type="button" className="bt-main" disabled={busy || !af.clientName.trim() || !af.time} onClick={() => void book()}>Book</button>
          </div>
          {appts.length === 0 ? <p className="bt-empty">No appointments on this day.</p> : (
            <div>{appts.map((a) => {
              const link = reminder(a);
              const closed = ["done", "no_show", "cancelled"].includes(a.status);
              return (
                <div key={a.id} className={`bt-appt${a.status === "cancelled" || a.status === "no_show" ? " dim" : ""}`}>
                  <div className="bt-time">{hhmm(a.startsAt)}</div>
                  <div>
                    <strong>{a.clientName}</strong> <span className={`bt-pill${a.status === "done" ? " ok" : a.status === "no_show" || a.status === "cancelled" ? " bad" : ""}`}>{STATUS[a.status]}</span>
                    <small>{[a.serviceName, a.stylistName ? `with ${a.stylistName}` : "any stylist", `${a.durationMinutes} min`, a.clientPhone].filter(Boolean).join(" · ")}</small>
                    {a.notes && <small>{a.notes}</small>}
                  </div>
                  <div className="bt-actions">
                    {link && !closed && <a className="bt-ghost" href={link} target="_blank" rel="noreferrer">Remind on WhatsApp</a>}
                    {a.status === "booked" && <button type="button" className="bt-ghost" disabled={busy} onClick={() => void setStatus(a, "arrived")}>Arrived</button>}
                    {!closed && <button type="button" className="bt-ghost" disabled={busy} onClick={() => void setStatus(a, "done")}>Done</button>}
                    {a.status === "booked" && <button type="button" className="bt-ghost" disabled={busy} onClick={() => void setStatus(a, "no_show")}>No-show</button>}
                    {!closed && <button type="button" className="bt-ghost" disabled={busy} onClick={() => void setStatus(a, "cancelled")}>Cancel</button>}
                  </div>
                </div>
              );
            })}</div>
          )}
        </div>
      )}

      {tab === "stylists" && (
        <div className="bt-card">
          {canSettings && (
            <>
              <h3>{editStylist ? "Change stylist" : "Add a stylist"}</h3>
              <p className="bt-note">Commission is a percentage of what the client pays for services, and a separate percentage of products sold. Tips are paid out in full on top.</p>
              <div className="bt-row">
                <label className="bt-field">Name<input value={sf.name} maxLength={120} onChange={(e) => setSf({ ...sf, name: e.target.value })} /></label>
                <label className="bt-field">Phone<input value={sf.phone} maxLength={40} onChange={(e) => setSf({ ...sf, phone: e.target.value })} /></label>
                <label className="bt-field">Services %<input type="number" min="0" max="100" step="0.5" value={sf.serviceCommissionPercent} onChange={(e) => setSf({ ...sf, serviceCommissionPercent: e.target.value })} /></label>
                <label className="bt-field">Products %<input type="number" min="0" max="100" step="0.5" value={sf.productCommissionPercent} onChange={(e) => setSf({ ...sf, productCommissionPercent: e.target.value })} /></label>
                <button type="button" className="bt-main" disabled={busy || !sf.name.trim()} onClick={() => void saveStylist()}>{editStylist ? "Save" : "Add stylist"}</button>
                {editStylist && <button type="button" className="bt-ghost" onClick={() => { setEditStylist(null); setSf(blankStylist); }}>Cancel</button>}
              </div>
            </>
          )}
          {stylists.length === 0 ? <p className="bt-empty">No stylists yet.</p> : (
            <div className="bt-scroll"><table className="bt-table"><thead><tr><th>Stylist</th><th className="num">Services</th><th className="num">Products</th><th /></tr></thead>
              <tbody>{stylists.map((s) => (
                <tr key={s.id}><td>{s.name}<small>{s.phone ?? ""}</small></td><td className="num">{s.serviceCommissionPercent}%</td><td className="num">{s.productCommissionPercent}%</td>
                  <td className="bt-act">{canSettings && <><button type="button" className="bt-ghost" onClick={() => { setEditStylist(s.id); setSf({ name: s.name, phone: s.phone ?? "", serviceCommissionPercent: String(s.serviceCommissionPercent), productCommissionPercent: String(s.productCommissionPercent) }); }}>Change</button>
                    <button type="button" className="bt-ghost" onClick={() => { if (window.confirm(`Remove ${s.name}? Past commission stays on record.`)) void act(async () => { await call(`/beauty/stylists/${s.id}`, "DELETE"); await loadStylists(); }, "Stylist removed"); }}>Remove</button></>}</td></tr>
              ))}</tbody></table></div>
          )}
        </div>
      )}

      {tab === "services" && (
        <div className="bt-card">
          {canProducts && (
            <>
              <h3>{editService ? "Change service" : "Add a service"}</h3>
              <p className="bt-note">A service is sold at the till like any item, but it never counts stock. The time is used when booking appointments.</p>
              <div className="bt-row">
                <label className="bt-field">Name<input value={vf.name} maxLength={200} onChange={(e) => setVf({ ...vf, name: e.target.value })} /></label>
                <label className="bt-field">Price (KSh)<input type="number" min="0" step="1" value={vf.price} onChange={(e) => setVf({ ...vf, price: e.target.value })} /></label>
                <label className="bt-field">Minutes<input type="number" min="5" max="600" step="5" value={vf.durationMinutes} onChange={(e) => setVf({ ...vf, durationMinutes: e.target.value })} /></label>
                {!editService && <label className="bt-field">Category<input value={vf.category} maxLength={100} placeholder="Hair, Nails…" onChange={(e) => setVf({ ...vf, category: e.target.value })} /></label>}
                <button type="button" className="bt-main" disabled={busy || !vf.name.trim() || vf.price === ""} onClick={() => void saveService()}>{editService ? "Save" : "Add service"}</button>
                {editService && <button type="button" className="bt-ghost" onClick={() => { setEditService(null); setVf(blankService); }}>Cancel</button>}
              </div>
            </>
          )}
          {services.length === 0 ? <p className="bt-empty">No services yet.</p> : (
            <div className="bt-scroll"><table className="bt-table"><thead><tr><th>Service</th><th className="num">Minutes</th><th className="num">Price</th><th /></tr></thead>
              <tbody>{services.map((s) => (
                <tr key={s.id}><td>{s.name}<small>{s.category ?? ""}</small></td><td className="num">{s.durationMinutes}</td><td className="num">{money(s.price)}</td>
                  <td className="bt-act">{canProducts && <><button type="button" className="bt-ghost" onClick={() => { setEditService(s.id); setVf({ name: s.name, price: String(Number(s.price)), durationMinutes: String(s.durationMinutes), category: s.category ?? "" }); }}>Change</button>
                    <button type="button" className="bt-ghost" onClick={() => { if (window.confirm(`Remove "${s.name}"? Past sales stay on record.`)) void act(async () => { await call(`/beauty/services/${s.id}`, "DELETE"); await loadServices(); }, "Service removed"); }}>Remove</button></>}</td></tr>
              ))}</tbody></table></div>
          )}
          {canProducts && (
            <>
              <h3>Already have them as products?</h3>
              <p className="bt-note">Tick products that are really services, such as ones you imported from a file. They stop counting stock.</p>
              <input type="search" placeholder="Search products…" value={markQ} onChange={(e) => setMarkQ(e.target.value)} />
              <div className="bt-scroll" style={{ maxHeight: 220, overflow: "auto" }}><table className="bt-table"><tbody>{candidates.map((p) => (
                <tr key={p.id}><td style={{ width: 34 }}><input type="checkbox" aria-label={`Tick ${p.name}`} checked={marked.has(p.id)} onChange={() => setMarked((s) => { const n = new Set(s); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; })} /></td><td>{p.name}</td></tr>
              ))}</tbody></table></div>
              <div><button type="button" className="bt-main" disabled={busy || !marked.size} onClick={() => void markServices()}>Turn {marked.size} into services</button></div>
            </>
          )}
        </div>
      )}

      {tab === "commission" && (
        <div className="bt-card">
          {!canReports ? <p className="bt-empty">You need permission to view reports.</p> : (
            <>
              <div className="bt-row bt-no-print">
                <label className="bt-field">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
                <label className="bt-field">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
                <button type="button" className="bt-ghost" onClick={() => window.print()}>Print</button>
              </div>
              <div className="bt-doc">
                <h2 className="bt-only-print">{shop}: stylist commission</h2>
                <p className="bt-note">{dmy(`${from}T12:00:00+03:00`)} to {dmy(`${to}T12:00:00+03:00`)}. Only sales where a stylist was chosen are counted. Voided sales are left out. Commission uses each stylist's current rates.</p>
                {comm.length === 0 ? <p className="bt-empty">No stylists yet.</p> : (
                  <div className="bt-scroll"><table className="bt-table">
                    <thead><tr><th>Stylist</th><th className="num">Clients</th><th className="num">Services</th><th className="num">Products</th><th className="num">Commission</th><th className="num">Tips</th><th className="num">To pay</th></tr></thead>
                    <tbody>
                      {comm.map((c) => <tr key={c.id}><td>{c.name}<small>{c.serviceCommissionPercent}% services, {c.productCommissionPercent}% products</small></td><td className="num">{c.clients}</td><td className="num">{money(c.services)}</td><td className="num">{money(c.products)}</td><td className="num">{money(c.commission)}</td><td className="num">{money(c.tips)}</td><td className="num"><strong>{money(c.payable)}</strong></td></tr>)}
                      <tr><th>Total</th><th className="num">{comm.reduce((n, c) => n + c.clients, 0)}</th><th className="num">{money(comm.reduce((n, c) => n + Number(c.services), 0))}</th><th className="num">{money(comm.reduce((n, c) => n + Number(c.products), 0))}</th><th className="num">{money(comm.reduce((n, c) => n + Number(c.commission), 0))}</th><th className="num">{money(comm.reduce((n, c) => n + Number(c.tips), 0))}</th><th className="num">{money(comm.reduce((n, c) => n + Number(c.payable), 0))}</th></tr>
                    </tbody>
                  </table></div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {tab === "clients" && (
        <div className="bt-card">
          <h3>Client notes</h3>
          <div className="bt-row">
            <label className="bt-field">Client<select value={clientId} onChange={(e) => void openClient(e.target.value)}><option value="">Choose…</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          </div>
          {profile && (
            <>
              <p className="bt-note"><strong>{profile.name}</strong>: {profile.visits} visit{profile.visits === 1 ? "" : "s"}, {money(profile.spent)} spent{profile.lastVisit ? `, last visit ${dmy(profile.lastVisit)}` : ""}.</p>
              <div className="bt-row">
                <label className="bt-field">Allergies or patch test<input value={pf.allergyNote} maxLength={300} disabled={!canCustomers} onChange={(e) => setPf({ ...pf, allergyNote: e.target.value })} /></label>
                <label className="bt-field">Preferences<input value={pf.preferences} maxLength={500} disabled={!canCustomers} onChange={(e) => setPf({ ...pf, preferences: e.target.value })} /></label>
                <label className="bt-field">Birthday<input type="date" value={pf.birthday} disabled={!canCustomers} onChange={(e) => setPf({ ...pf, birthday: e.target.value })} /></label>
                {canCustomers && <button type="button" className="bt-main" disabled={busy} onClick={() => void saveProfile()}>Save notes</button>}
              </div>
            </>
          )}
          <h3>Clients who have not been back</h3>
          <div className="bt-row"><label className="bt-field">Not seen for<select value={lapseDays} onChange={(e) => setLapseDays(e.target.value)}>{["30", "60", "90", "180"].map((d) => <option key={d} value={d}>{d} days</option>)}</select></label></div>
          {!overview || overview.lapsed.length === 0 ? <p className="bt-empty">Nobody to bring back yet.</p> : (
            <div className="bt-scroll"><table className="bt-table"><tbody>{overview.lapsed.map((c) => {
              const link = wa(c.phone, `Hello ${c.name.split(" ")[0]}, we miss you at ${shop}! Book your next appointment with us. Thank you.`);
              return <tr key={c.id}><td>{c.name}<small>{c.phone ?? "No phone"}</small></td><td>Last visit {dmy(c.lastVisit)}<small>{c.visits} visit{c.visits === 1 ? "" : "s"}</small></td><td className="bt-act">{link && <a className="bt-ghost" href={link} target="_blank" rel="noreferrer">WhatsApp</a>}</td></tr>;
            })}</tbody></table></div>
          )}
          <h3>Birthdays in the next 30 days</h3>
          {!overview || overview.birthdays.length === 0 ? <p className="bt-empty">No birthdays soon. Add them in the client notes above.</p> : (
            <div className="bt-scroll"><table className="bt-table"><tbody>{overview.birthdays.map((c) => {
              const link = wa(c.phone, `Happy birthday ${c.name.split(" ")[0]}! From all of us at ${shop}. Treat yourself this month.`);
              return <tr key={c.id}><td>{c.name}</td><td>{c.birthday}{c.inDays === 0 ? " (today)" : `, in ${c.inDays} day${c.inDays === 1 ? "" : "s"}`}</td><td className="bt-act">{link && <a className="bt-ghost" href={link} target="_blank" rel="noreferrer">WhatsApp</a>}</td></tr>;
            })}</tbody></table></div>
          )}
        </div>
      )}
    </section>
  );
}
