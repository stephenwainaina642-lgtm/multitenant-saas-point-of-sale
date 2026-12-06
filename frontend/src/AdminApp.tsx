import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, Building2, Home, LayoutGrid, LogOut, RefreshCw, Search, ShieldCheck, X } from "lucide-react";
import PasswordInput from "./PasswordInput";
import PlatformAdmin from "./PlatformAdmin";
import { apiRequest, SESSION_MARKER } from "./api/client";
import { money } from "./money";

/**
 * nexaPOS Control: the platform owner's own phone app (installable from /admin.html).
 * It uses the same sign-in and the same /platform API as the full console; the "Console" tab opens the full console for
 * everything that is not needed on the go (plans, payments, licences, automation, invites, quotes, deletions).
 */
type Biz = {
  id: string; name: string; businessType: string; isActive: boolean; createdAt: string; ownerName: string | null; ownerEmail: string | null;
  approvalStatus: "approved" | "pending" | "rejected"; package: "retail" | "hotel"; modules: string[];
  users: number; products: number; salesCount: number; salesTotal: string; sales30dCount: number; sales30dTotal: string; lastSaleAt: string | null;
};
type Overview = { totals: { businesses: number; pending: number; suspended: number; activeLast30Days: number; users: number }; businesses: Biz[] };
type Audit = { id: string; action: string; businessId: string | null; reason: string; adminName: string; createdAt: string };
type Tab = "home" | "businesses" | "console" | "activity";
type Act = "approve" | "reject" | "suspend" | "reactivate" | "reset-owner";

const KEY = "platform_token";
const MODULES: Record<string, string> = { tables: "Tables & orders", rooms: "Rooms & stays", purchasing: "Suppliers & purchases", documents: "Quotations & invoices", layby: "Lay-by", loyalty: "Loyalty points", etims: "KRA eTIMS", pharmacy: "Pharmacy", assistant: "AI voice assistant", payroll: "Payroll & salary payouts" };
const ACT_LABEL: Record<Act, string> = { approve: "Approve", reject: "Reject", suspend: "Suspend", reactivate: "Reactivate", "reset-owner": "Reset owner password" };
const msg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
const kes = (v: string | number) => money(v);
const ago = (iso: string | null) => {
  if (!iso) return "never";
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 2) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d < 30 ? `${d} day${d === 1 ? "" : "s"} ago` : new Date(iso).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric" });
};
const status = (b: Biz) => (b.approvalStatus === "pending" ? "pending" : b.approvalStatus === "rejected" ? "rejected" : !b.isActive ? "suspended" : "active");
const STATUS_LABEL = { pending: "Waiting", rejected: "Rejected", suspended: "Suspended", active: "Active" } as const;

export default function AdminApp() {
  const [token, setToken] = useState(() => { try { return sessionStorage.getItem(KEY) || ""; } catch { return ""; } });
  const [form, setForm] = useState({ email: "", password: "", code: "" });
  const [tab, setTab] = useState<Tab>("home");
  const [data, setData] = useState<Overview | null>(null);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [admin, setAdmin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "pending" | "active" | "suspended">("all");
  const [open, setOpen] = useState<Biz | null>(null);
  const [act, setAct] = useState<Act | null>(null);
  const [reason, setReason] = useState("");
  const [mods, setMods] = useState<string[]>([]);
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    try {
      const [o, a, me] = await Promise.all([
        apiRequest<Overview>("/platform/overview", { token: SESSION_MARKER }),
        apiRequest<Audit[]>("/platform/audit", { token: SESSION_MARKER }),
        apiRequest<{ name: string }>("/platform/me", { token: SESSION_MARKER }),
      ]);
      setData(o.data ?? null); setAudit(a.data ?? []); setAdmin(me.data?.name ?? ""); setError("");
    } catch (e) {
      const m = msg(e);
      if (/sign in|expired|unauthor|token/i.test(m)) { try { sessionStorage.removeItem(KEY); } catch { /* ignore */ } setToken(""); }
      setError(m);
    }
  }, []);
  useEffect(() => { if (token) void load(); }, [token, load]);
  // Fresh numbers when the app is brought back to the front.
  useEffect(() => {
    const on = () => { if (token && document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [token, load]);

  async function signIn(ev: React.FormEvent) {
    ev.preventDefault(); setBusy(true); setError("");
    try {
      await apiRequest("/platform/login", { method: "POST", body: form });
      sessionStorage.setItem(KEY, SESSION_MARKER); setToken(SESSION_MARKER); setForm({ email: "", password: "", code: "" });
    } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  }
  async function signOut() {
    try { await apiRequest("/platform/logout", { method: "POST" }); } catch { /* the cookie expires on its own */ }
    try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
    setToken(""); setData(null); setOpen(null);
  }
  const post = async (path: string, body: object) => {
    setBusy(true); setError("");
    try { return await apiRequest<{ temporaryPassword?: string | null; ownerEmail?: string }>(path, { method: "POST", token: SESSION_MARKER, body }); }
    catch (e) { setError(msg(e)); return null; } finally { setBusy(false); }
  };
  async function runAct(ev: React.FormEvent) {
    ev.preventDefault(); if (!open || !act) return;
    const r = await post(`/platform/businesses/${open.id}/${act}`, { reason });
    if (!r) return;
    setNote(act === "reset-owner" && r.data?.temporaryPassword ? `Temporary password for ${r.data.ownerEmail}: ${r.data.temporaryPassword}. Shown once, give it to the owner.` : `${ACT_LABEL[act]}: done`);
    setAct(null); setReason(""); setOpen(null); await load();
  }
  async function saveModules(ev: React.FormEvent) {
    ev.preventDefault(); if (!open) return;
    const wanted = Object.keys(MODULES).filter((m) => mods.includes(m));
    const r = await post(`/platform/businesses/${open.id}/modules`, { modules: wanted, reason });
    if (!r) return;
    setNote(`Features updated for ${open.name}`); setReason(""); setOpen(null); await load();
  }
  const openBiz = (b: Biz) => { setOpen(b); setAct(null); setReason(""); setMods(b.modules); setError(""); };

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data?.businesses ?? []).filter((b) => (filter === "all" || (filter === "pending" ? status(b) === "pending" : filter === "active" ? status(b) === "active" : status(b) === "suspended")) && (!s || `${b.name} ${b.ownerName ?? ""} ${b.ownerEmail ?? ""}`.toLowerCase().includes(s)));
  }, [data, q, filter]);
  const pending = (data?.businesses ?? []).filter((b) => status(b) === "pending");
  const sales30 = (data?.businesses ?? []).reduce((n, b) => n + Number(b.sales30dTotal || 0), 0);
  const nameOf = (id: string | null) => data?.businesses.find((b) => b.id === id)?.name ?? "";

  if (!token) {
    return (
      <main className="pa pa-login">
        <div className="pa-mark" aria-hidden="true"><ShieldCheck size={34} strokeWidth={1.7} /></div>
        <h1>nexaPOS Control</h1>
        <p className="pa-sub">Platform owner sign-in</p>
        <form onSubmit={signIn} className="pa-form">
          <input type="email" placeholder="Admin e-mail" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="username" required />
          <PasswordInput placeholder="Password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="current-password" required />
          <input inputMode="numeric" maxLength={6} placeholder="6-digit authenticator code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.replace(/\D/g, "") })} autoComplete="one-time-code" required />
          {error && <p className="pa-error" role="alert">{error}</p>}
          <button className="pa-btn pa-btn-gold" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        </form>
        <p className="pa-foot">Restricted area. Every action is logged.</p>
      </main>
    );
  }

  return (
    <div className="pa pa-shell">
      <header className="pa-top">
        <div className="pa-brand"><span className="pa-dot" /> <strong>nexaPOS Control</strong></div>
        <div className="pa-top-actions">
          <button className="pa-icon" onClick={() => void load()} aria-label="Refresh"><RefreshCw size={18} /></button>
          <button className="pa-icon" onClick={() => void signOut()} aria-label="Sign out"><LogOut size={18} /></button>
        </div>
      </header>

      <div className={tab === "console" ? "pa-body pa-console" : "pa-body"}>
        {error && <p className="pa-error pa-banner" role="alert">{error}</p>}
        {note && <p className="pa-note" role="status" onClick={() => setNote("")}>{note}</p>}

        {tab === "home" && (<>
          <p className="pa-hello">Hello{admin ? `, ${admin}` : ""}</p>
          <section className="pa-hero">
            <span>Sales across all businesses, last 30 days</span>
            <strong>{kes(sales30)}</strong>
            <span>{data?.totals.businesses ?? 0} businesses · {data?.totals.users ?? 0} users</span>
          </section>
          <section className="pa-kpis">
            <button onClick={() => { setFilter("active"); setTab("businesses"); }}><b>{data?.totals.activeLast30Days ?? 0}</b><span>Active, 30 days</span></button>
            <button onClick={() => { setFilter("pending"); setTab("businesses"); }} className={pending.length ? "pa-attn" : ""}><b>{data?.totals.pending ?? 0}</b><span>Waiting approval</span></button>
            <button onClick={() => { setFilter("suspended"); setTab("businesses"); }}><b>{data?.totals.suspended ?? 0}</b><span>Suspended</span></button>
            <button onClick={() => { setFilter("all"); setTab("businesses"); }}><b>{data?.totals.businesses ?? 0}</b><span>All businesses</span></button>
          </section>
          {pending.length > 0 && (
            <section className="pa-card">
              <h2>Needs your decision</h2>
              {pending.map((b) => (
                <button key={b.id} className="pa-row" onClick={() => openBiz(b)}>
                  <span><strong>{b.name}</strong><small>{b.ownerName ?? "Owner"} · registered {ago(b.createdAt)}</small></span><em className="pa-pill pa-pending">Review</em>
                </button>))}
            </section>)}
          <section className="pa-card">
            <h2>Recent activity</h2>
            {audit.length === 0 ? <p className="pa-empty">Nothing yet.</p> : audit.slice(0, 5).map((a) => (
              <div key={a.id} className="pa-log"><strong>{a.action.replace(/[._]/g, " ")}</strong><small>{nameOf(a.businessId) || "Platform"} · {a.adminName} · {ago(a.createdAt)}</small></div>))}
            <button className="pa-link" onClick={() => setTab("activity")}>See all activity</button>
          </section>
        </>)}

        {tab === "businesses" && (<>
          <div className="pa-search"><Search size={18} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search business or owner" aria-label="Search" /></div>
          <div className="pa-chips">
            {(["all", "pending", "active", "suspended"] as const).map((f) => <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>{f === "all" ? "All" : f === "pending" ? "Waiting" : f === "active" ? "Active" : "Suspended"}</button>)}
          </div>
          {list.length === 0 ? <p className="pa-empty">No businesses match.</p> : list.map((b) => (
            <button key={b.id} className="pa-biz" onClick={() => openBiz(b)}>
              <div className="pa-biz-top"><strong>{b.name}</strong><em className={`pa-pill pa-${status(b)}`}>{STATUS_LABEL[status(b)]}</em></div>
              <small>{b.ownerName ?? "No owner"} · {b.businessType}</small>
              <div className="pa-biz-nums"><span><b>{kes(b.sales30dTotal)}</b> last 30 days</span><span>Last sale {ago(b.lastSaleAt)}</span></div>
            </button>))}
        </>)}

        {tab === "activity" && (<>
          <h2 className="pa-h">Activity log</h2>
          {audit.length === 0 ? <p className="pa-empty">Nothing yet.</p> : audit.map((a) => (
            <div key={a.id} className="pa-card pa-logcard"><strong>{a.action.replace(/[._]/g, " ")}</strong><small>{nameOf(a.businessId) || "Platform"} · {a.adminName} · {new Date(a.createdAt).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" })}</small>{a.reason && <p>{a.reason}</p>}</div>))}
        </>)}

        {tab === "console" && <div className="pa-paper"><PlatformAdmin /></div>}
      </div>

      <nav className="pa-nav" aria-label="Sections">
        {([["home", "Home", Home], ["businesses", "Businesses", Building2], ["activity", "Activity", Activity], ["console", "Console", LayoutGrid]] as const).map(([id, label, Icon]) => (
          <button key={id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}><Icon size={22} strokeWidth={1.8} /><span>{label}</span></button>))}
      </nav>

      {open && (
        <div className="pa-sheet-wrap" onClick={() => setOpen(null)}>
          <div className="pa-sheet" role="dialog" aria-label={open.name} onClick={(e) => e.stopPropagation()}>
            <div className="pa-sheet-head"><div><h2>{open.name}</h2><small>{open.ownerName ?? "No owner"}{open.ownerEmail ? ` · ${open.ownerEmail}` : ""}</small></div><button className="pa-icon" onClick={() => setOpen(null)} aria-label="Close"><X size={20} /></button></div>
            <div className="pa-stats">
              <div><b>{kes(open.sales30dTotal)}</b><span>Last 30 days</span></div>
              <div><b>{open.sales30dCount}</b><span>Sales, 30 days</span></div>
              <div><b>{open.users}</b><span>Users</span></div>
              <div><b>{open.products}</b><span>Products</span></div>
            </div>
            <p className="pa-meta"><em className={`pa-pill pa-${status(open)}`}>{STATUS_LABEL[status(open)]}</em> {open.package === "hotel" ? "Hotel & restaurant" : "Retail"} package · registered {ago(open.createdAt)}</p>
            {error && <p className="pa-error" role="alert">{error}</p>}

            {act ? (
              <form onSubmit={runAct} className="pa-form">
                <h3>{ACT_LABEL[act]}</h3>
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (kept in the activity log)" required rows={3} />
                <div className="pa-two"><button type="button" className="pa-btn" onClick={() => setAct(null)}>Back</button><button className={`pa-btn ${act === "reject" || act === "suspend" ? "pa-btn-red" : "pa-btn-gold"}`} disabled={busy}>{busy ? "Working…" : `Confirm ${ACT_LABEL[act].toLowerCase()}`}</button></div>
              </form>
            ) : (<>
              <div className="pa-actions">
                {open.approvalStatus === "pending" && <><button className="pa-btn pa-btn-gold" onClick={() => setAct("approve")}>Approve</button><button className="pa-btn pa-btn-red" onClick={() => setAct("reject")}>Reject</button></>}
                {open.approvalStatus === "approved" && (open.isActive ? <button className="pa-btn pa-btn-red" onClick={() => setAct("suspend")}>Suspend</button> : <button className="pa-btn pa-btn-gold" onClick={() => setAct("reactivate")}>Reactivate</button>)}
                {open.approvalStatus === "approved" && <button className="pa-btn" onClick={() => setAct("reset-owner")}>Reset owner password</button>}
              </div>
              <form onSubmit={saveModules} className="pa-form">
                <h3>Features</h3>
                <div className="pa-mods">
                  {Object.entries(MODULES).map(([k, label]) => (
                    <label key={k} className={mods.includes(k) ? "on" : ""}><input type="checkbox" checked={mods.includes(k)} onChange={(e) => setMods(e.target.checked ? [...mods, k] : mods.filter((m) => m !== k))} /><span>{label}</span></label>))}
                </div>
                {Object.keys(MODULES).filter((m) => mods.includes(m)).join() !== Object.keys(MODULES).filter((m) => open.modules.includes(m)).join() && (<>
                  <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for the change" required />
                  <button className="pa-btn pa-btn-gold" disabled={busy}>{busy ? "Saving…" : "Save features"}</button>
                </>)}
              </form>
            </>)}
          </div>
        </div>)}
    </div>
  );
}
