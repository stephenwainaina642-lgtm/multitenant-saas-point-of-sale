import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import { useNotify } from "./useNotify";
import { whatsappNumber } from "./CreditWorkspace";
import "./MembershipsWorkspace.css";

type Plan = { id: string; name: string; price: string; durationDays: number | null; visits: number | null };
type Member = { id: string; customerId: string; name: string; phone: string | null; plan: string; startsOn: string; expiresOn: string | null; visitsLeft: number | null; daysLeft: number | null; state: string; lastVisit: string | null; visitsMade: number };
type Summary = { active: number; expiring: number; expired: number; usedUp: number; frozen: number; checkInsToday: number; checkInsWeek: number };
type Today = { name: string; plan: string; at: string };
type Tab = "door" | "members" | "plans";

const STATE: Record<string, string> = { active: "Active", expiring: "Ending soon", expired: "Expired", used_up: "No visits left", frozen: "Frozen", cancelled: "Cancelled" };
const dmy = (d: string) => new Date(`${d}T12:00:00+03:00`).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Nairobi" });
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Nairobi" });
const planText = (p: Plan) => [p.durationDays ? `${p.durationDays} days` : "", p.visits ? `${p.visits} visits` : ""].filter(Boolean).join(" + ");

/** Memberships and visit packs for gyms, salons, spas and clubs: sold at the till, checked in at the door. */
export default function MembershipsWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const shop = sessionStorage.getItem("pos_business_name") || "us";
  const canManage = can("customers.manage"), canPlans = can("products.manage");
  const [tab, setTab] = useState<Tab>("door");
  const [sum, setSum] = useState<Summary | null>(null);
  const [today, setToday] = useState<Today[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [q, setQ] = useState("");
  const [state, setState] = useState("");
  const [matches, setMatches] = useState<Member[]>([]);
  const [result, setResult] = useState<{ ok: boolean; text: string; sub?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const call = useCallback(<T,>(path: string, method = "GET", body?: unknown) => apiRequest<T>(path, { method: method as "GET", token, businessId, ...(body !== undefined && { body }) }), [token, businessId]);

  const blank = { name: "", price: "", days: "30", visits: "" };
  const [pf, setPf] = useState(blank);
  const [editPlan, setEditPlan] = useState<string | null>(null);

  const loadTop = useCallback(async () => {
    const [s, t] = await Promise.all([call<Summary>("/memberships/summary").catch(() => null), call<Today[]>("/memberships/checkins/today").catch(() => null)]);
    if (s?.data) setSum(s.data); if (t?.data) setToday(t.data);
  }, [call]);
  const loadPlans = useCallback(async () => { const r = await call<Plan[]>("/memberships/plans").catch(() => null); if (r?.data) setPlans(r.data); }, [call]);
  const loadMembers = useCallback(async () => {
    const r = await call<Member[]>(`/memberships/members?state=${encodeURIComponent(state)}&q=${encodeURIComponent(q)}`).catch(() => null);
    if (r?.data) setMembers(r.data);
  }, [call, state, q]);
  useEffect(() => { void loadTop(); void loadPlans(); }, [loadTop, loadPlans]);
  useEffect(() => { if (tab === "members") void loadMembers(); }, [tab, loadMembers]);
  useEffect(() => {
    if (tab !== "door") return;
    const term = q.trim();
    if (term.length < 2) { setMatches([]); return; }
    let live = true;
    const h = setTimeout(() => { void call<Member[]>(`/memberships/members?q=${encodeURIComponent(term)}`).then((r) => { if (live && r.data) setMatches(r.data); }).catch(() => undefined); }, 250);
    return () => { live = false; clearTimeout(h); };
  }, [tab, q, call]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true); setError(""); setMessage("");
    try { await fn(); if (ok) setMessage(ok); await loadTop(); } catch (e) { setError(e instanceof Error ? e.message : "That did not work"); } finally { setBusy(false); }
  };

  const checkIn = async (m: Member) => {
    setBusy(true); setResult(null);
    try {
      const r = await call<{ name: string; plan: string; expiresOn: string | null; daysLeft: number | null; visitsLeft: number | null }>("/memberships/checkin", "POST", { membershipId: m.id });
      const d = r.data!;
      const sub = [d.plan, d.visitsLeft !== null ? `${d.visitsLeft} visit${d.visitsLeft === 1 ? "" : "s"} left` : "", d.expiresOn ? `valid until ${dmy(d.expiresOn)}${d.daysLeft !== null && d.daysLeft <= 7 ? ` (${d.daysLeft} day${d.daysLeft === 1 ? "" : "s"} left)` : ""}` : ""].filter(Boolean).join(" · ");
      setResult({ ok: true, text: `${d.name} is in`, sub });
      setQ(""); setMatches([]); await loadTop();
    } catch (e) { setResult({ ok: false, text: e instanceof Error ? e.message : "Could not check in" }); } finally { setBusy(false); }
  };

  const renewLink = (m: Member) => {
    const n = whatsappNumber(m.phone);
    if (!n) return null;
    const what = m.state === "expired" ? `expired on ${dmy(m.expiresOn!)}` : m.state === "used_up" ? "has no visits left" : `ends on ${dmy(m.expiresOn!)}`;
    return `https://wa.me/${n}?text=${encodeURIComponent(`Hello ${m.name.split(" ")[0]}, your ${m.plan} at ${shop} ${what}. Renew to keep your place. Thank you!`)}`;
  };

  const savePlan = () => act(async () => {
    const body = { name: pf.name, price: Number(pf.price), durationDays: pf.days === "" ? null : Number(pf.days), visits: pf.visits === "" ? null : Number(pf.visits) };
    if (editPlan) await call(`/memberships/plans/${editPlan}`, "PUT", body); else await call("/memberships/plans", "POST", body);
    setEditPlan(null); setPf(blank); await loadPlans();
  }, editPlan ? "Plan saved" : "Plan added");

  const tiles: [string, number | undefined, string][] = [["Active members", sum?.active, ""], ["Ending in 7 days", sum?.expiring, "warn"], ["Lapsed", sum ? sum.expired + sum.usedUp : undefined, "bad"], ["Checked in today", sum?.checkInsToday, ""]];

  return (
    <section className="mb">
      <div className="mb-head"><p>Memberships and visit packs. Sell a plan at the till like any item, choosing the customer first. Then check members in here at the door.</p></div>
      <div className="mb-tiles">{tiles.map(([l, n, c]) => <div key={l} className={`mb-tile ${c}`}><b>{n ?? "–"}</b><span>{l}</span></div>)}</div>
      <div className="mb-tabs" role="tablist">
        {([["door", "Check-in"], ["members", "Members"], ["plans", `Plans (${plans.length})`]] as [Tab, string][]).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === "door" && (
        <div className="mb-card">
          <label className="mb-field">Find the member<input type="search" autoFocus placeholder="Name or phone number" value={q} onChange={(e) => { setQ(e.target.value); setResult(null); }} /></label>
          {result && <div className={`mb-result ${result.ok ? "ok" : "no"}`} role="status">{result.text}{result.sub && <small>{result.sub}</small>}</div>}
          {matches.length > 0 && (
            <div>{matches.map((m) => (
              <div key={m.id} className="mb-match">
                <div><strong>{m.name}</strong> <span className={`mb-pill${m.state === "active" ? " ok" : m.state === "expiring" ? "" : " bad"}`}>{STATE[m.state]}</span>
                  <small>{m.plan}{m.visitsLeft !== null ? ` · ${m.visitsLeft} visits left` : ""}{m.expiresOn ? ` · until ${dmy(m.expiresOn)}` : ""}</small></div>
                <button type="button" className="mb-main" disabled={busy} onClick={() => void checkIn(m)}>Check in</button>
              </div>
            ))}</div>
          )}
          {q.trim().length >= 2 && matches.length === 0 && <p className="mb-empty">No membership found for that name or number. Sell them a plan at the till first.</p>}
          <h3>In today ({today.length})</h3>
          {today.length === 0 ? <p className="mb-empty">Nobody has checked in yet today.</p> : (
            <div className="mb-scroll"><table className="mb-table"><tbody>{today.map((t, i) => <tr key={i}><td>{t.name}<small>{t.plan}</small></td><td className="num">{hhmm(t.at)}</td></tr>)}</tbody></table></div>
          )}
        </div>
      )}

      {tab === "members" && (
        <div className="mb-card">
          <div className="mb-row">
            <label className="mb-field">Search<input type="search" placeholder="Name or phone" value={q} onChange={(e) => setQ(e.target.value)} /></label>
            <label className="mb-field">Show<select value={state} onChange={(e) => setState(e.target.value)}><option value="">Everyone</option><option value="active">Active</option><option value="expiring">Ending soon</option><option value="expired">Expired</option><option value="used_up">No visits left</option><option value="frozen">Frozen</option><option value="cancelled">Cancelled</option></select></label>
          </div>
          {members.length === 0 ? <p className="mb-empty">No members to show.</p> : (
            <div className="mb-scroll"><table className="mb-table">
              <thead><tr><th>Member</th><th>Plan</th><th>Until</th><th className="num">Visits left</th><th>Status</th><th /></tr></thead>
              <tbody>{members.map((m) => {
                const link = ["expiring", "expired", "used_up"].includes(m.state) ? renewLink(m) : null;
                return (
                  <tr key={m.id}>
                    <td>{m.name}<small>{m.phone ?? ""}{m.visitsMade ? ` · ${m.visitsMade} visit${m.visitsMade === 1 ? "" : "s"}` : ""}</small></td>
                    <td>{m.plan}</td>
                    <td>{m.expiresOn ? dmy(m.expiresOn) : "No end date"}</td>
                    <td className="num">{m.visitsLeft ?? "–"}</td>
                    <td><span className={`mb-pill${m.state === "active" ? " ok" : m.state === "expiring" ? "" : " bad"}`}>{STATE[m.state]}</span></td>
                    <td className="mb-act">
                      {link && <a className="mb-ghost" href={link} target="_blank" rel="noreferrer">WhatsApp</a>}
                      {canManage && m.state === "frozen" && <button type="button" className="mb-ghost" disabled={busy} onClick={() => void act(async () => { await call(`/memberships/members/${m.id}/unfreeze`, "POST", {}); await loadMembers(); }, "Unfrozen. The end date moved out by the days it was frozen.")}>Unfreeze</button>}
                      {canManage && ["active", "expiring"].includes(m.state) && m.expiresOn && <button type="button" className="mb-ghost" disabled={busy} onClick={() => void act(async () => { await call(`/memberships/members/${m.id}/freeze`, "POST", {}); await loadMembers(); }, "Frozen")}>Freeze</button>}
                      {canManage && m.state !== "cancelled" && <button type="button" className="mb-ghost" disabled={busy} onClick={() => {
                        const v = window.prompt(m.expiresOn ? "Days to add (use a minus number to take days off):" : "Visits to add (use a minus number to take visits off):", "7");
                        if (v === null || v.trim() === "" || !Number.isInteger(Number(v))) return;
                        void act(async () => { await call(`/memberships/members/${m.id}/adjust`, "POST", m.expiresOn ? { addDays: Number(v) } : { addVisits: Number(v) }); await loadMembers(); }, "Updated");
                      }}>{m.expiresOn ? "Add days" : "Add visits"}</button>}
                      {canManage && m.state !== "cancelled" && <button type="button" className="mb-ghost" disabled={busy} onClick={() => { if (window.confirm(`Cancel ${m.name}'s ${m.plan}? This does not refund them.`)) void act(async () => { await call(`/memberships/members/${m.id}/cancel`, "POST", {}); await loadMembers(); }, "Cancelled"); }}>Cancel</button>}
                    </td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          )}
        </div>
      )}

      {tab === "plans" && (
        <div className="mb-card">
          {canPlans && (
            <>
              <h3>{editPlan ? "Change plan" : "Add a plan"}</h3>
              <p className="mb-note">A plan lasts a number of days, gives a number of visits, or both. For a gym, set 30 days. For a salon pack, set 5 visits and leave days empty. Changing a plan affects only new sales.</p>
              <div className="mb-row">
                <label className="mb-field">Name<input value={pf.name} maxLength={200} placeholder="Monthly gym, 5 massage pack…" onChange={(e) => setPf({ ...pf, name: e.target.value })} /></label>
                <label className="mb-field">Price (KSh)<input type="number" min="0" step="1" value={pf.price} onChange={(e) => setPf({ ...pf, price: e.target.value })} /></label>
                <label className="mb-field">Days<input type="number" min="1" max="3650" value={pf.days} onChange={(e) => setPf({ ...pf, days: e.target.value })} /></label>
                <label className="mb-field">Visits<input type="number" min="1" max="1000" value={pf.visits} onChange={(e) => setPf({ ...pf, visits: e.target.value })} /></label>
                <button type="button" className="mb-main" disabled={busy || !pf.name.trim() || pf.price === "" || (pf.days === "" && pf.visits === "")} onClick={() => void savePlan()}>{editPlan ? "Save" : "Add plan"}</button>
                {editPlan && <button type="button" className="mb-ghost" onClick={() => { setEditPlan(null); setPf(blank); }}>Cancel</button>}
              </div>
            </>
          )}
          {plans.length === 0 ? <p className="mb-empty">No plans yet.</p> : (
            <div className="mb-scroll"><table className="mb-table"><thead><tr><th>Plan</th><th>Lasts</th><th className="num">Price</th><th /></tr></thead>
              <tbody>{plans.map((p) => (
                <tr key={p.id}><td>{p.name}</td><td>{planText(p)}</td><td className="num">{money(p.price)}</td>
                  <td className="mb-act">{canPlans && <>
                    <button type="button" className="mb-ghost" onClick={() => { setEditPlan(p.id); setPf({ name: p.name, price: String(Number(p.price)), days: p.durationDays ? String(p.durationDays) : "", visits: p.visits ? String(p.visits) : "" }); }}>Change</button>
                    <button type="button" className="mb-ghost" onClick={() => { if (window.confirm(`Remove "${p.name}"? Members keep their memberships.`)) void act(async () => { await call(`/memberships/plans/${p.id}`, "DELETE"); await loadPlans(); }, "Plan removed"); }}>Remove</button></>}</td></tr>
              ))}</tbody></table></div>
          )}
        </div>
      )}
    </section>
  );
}
