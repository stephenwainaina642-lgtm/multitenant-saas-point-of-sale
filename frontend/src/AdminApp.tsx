import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, Building2, ChevronRight, Home, LayoutGrid, LogOut, RefreshCw, Search, ShieldCheck, X } from "lucide-react";
import PasswordInput from "./PasswordInput";
import PlatformAdmin from "./PlatformAdmin";
import { API_BASE_URL, apiRequest, SESSION_MARKER } from "./api/client";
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
  const [probe, setProbe] = useState<{ ms: number; db: boolean; at: Date } | null>(null);

  const load = useCallback(async () => {
    // Real health probe: round trip to the API and whether it can reach its database.
    const t0 = performance.now();
    fetch(`${API_BASE_URL}/health/ready`, { cache: "no-store" }).then((r) => setProbe({ ms: Math.round(performance.now() - t0), db: r.ok, at: new Date() })).catch(() => setProbe({ ms: Math.round(performance.now() - t0), db: false, at: new Date() }));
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
  const DAY = 86400000;
  const dormant = (data?.businesses ?? []).filter((b) => status(b) === "active" && (b.lastSaleAt ? Date.now() - new Date(b.lastSaleAt).getTime() > 14 * DAY : Date.now() - new Date(b.createdAt).getTime() > 7 * DAY));
  const suspended = (data?.businesses ?? []).filter((b) => status(b) === "suspended");
  const top = [...(data?.businesses ?? [])].sort((a, b) => Number(b.sales30dTotal) - Number(a.sales30dTotal)).filter((b) => Number(b.sales30dTotal) > 0).slice(0, 6);
  const topMax = Math.max(1, ...top.map((b) => Number(b.sales30dTotal)));
  const counts = { all: data?.businesses.length ?? 0, pending: pending.length, active: (data?.businesses ?? []).filter((b) => status(b) === "active").length, suspended: suspended.length };
  const sales30 = (data?.businesses ?? []).reduce((n, b) => n + Number(b.sales30dTotal || 0), 0);
  const nameOf = (id: string | null) => data?.businesses.find((b) => b.id === id)?.name ?? "";

  if (!token) {
    return (
      <main className="pa pa-login">
        <div className="pa-login-card">
          <div className="pa-login-head"><ShieldCheck size={22} strokeWidth={1.6} /><span>nexaPOS / control plane</span></div>
          <h1>Authenticate</h1>
          <p className="pa-sub">Platform operator access. Email, password and a 6-digit TOTP code.</p>
          <form onSubmit={signIn} className="pa-form">
            <label className="pa-lbl">identity<input type="email" placeholder="operator@domain" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="username" required /></label>
            <label className="pa-lbl">secret<PasswordInput placeholder="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="current-password" required /></label>
            <label className="pa-lbl">totp<input className="pa-mono" inputMode="numeric" maxLength={6} placeholder="000000" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.replace(/\D/g, "") })} autoComplete="one-time-code" required /></label>
            {error && <p className="pa-error" role="alert">{error}</p>}
            <button className="pa-btn pa-btn-primary" disabled={busy}>{busy ? "authenticating…" : "Sign in"}</button>
          </form>
          <p className="pa-foot">Restricted. Every action is written to the audit log.</p>
        </div>
      </main>
    );
  }

  return (
    <div className="pa pa-shell">
      <header className="pa-top">
        <div className="pa-brand"><span className="pa-glyph">n</span><strong>control</strong><span className="pa-env">prod</span>{admin && <small>@{admin.toLowerCase()}</small>}</div>
        <div className="pa-top-actions">
          <button className="pa-icon" onClick={() => void load()} aria-label="Refresh"><RefreshCw size={17} /></button>
          <button className="pa-icon" onClick={() => void signOut()} aria-label="Sign out"><LogOut size={17} /></button>
        </div>
      </header>
      <div className="pa-status" role="status">
        <span className={`pa-led ${!probe ? "wait" : probe.db ? (probe.ms > 2500 ? "warn" : "ok") : "bad"}`} />
        <span>{!probe ? "probing…" : probe.db ? (probe.ms > 2500 ? "api slow (cold start?)" : "all systems nominal") : "database unreachable"}</span>
        <span className="pa-sep" />
        <span>api {probe ? `${probe.ms}ms` : "–"}</span>
        <span className="pa-sep" />
        <span>db {probe ? (probe.db ? "ok" : "down") : "–"}</span>
        <span className="pa-fill" />
        <span>{(probe?.at ?? new Date()).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit", hour12: false })}</span>
      </div>

      <div className={tab === "console" ? "pa-body pa-console" : "pa-body"}>
        {error && <p className="pa-error pa-banner" role="alert">{error}</p>}
        {note && <p className="pa-note" role="status" onClick={() => setNote("")}>{note}</p>}

        {tab === "home" && (<>
          <section className="pa-metrics">
            <div className="pa-metric pa-wide"><span className="pa-k">sales_30d · all businesses</span><strong className="pa-v pa-xl">{kes(sales30)}</strong></div>
            <button className="pa-metric" onClick={() => { setFilter("all"); setTab("businesses"); }}><span className="pa-k">businesses</span><strong className="pa-v">{data?.totals.businesses ?? 0}</strong></button>
            <button className="pa-metric" onClick={() => { setFilter("active"); setTab("businesses"); }}><span className="pa-k">active_30d</span><strong className="pa-v">{data?.totals.activeLast30Days ?? 0}<small>/{data?.totals.businesses ?? 0}</small></strong></button>
            <div className="pa-metric"><span className="pa-k">users</span><strong className="pa-v">{data?.totals.users ?? 0}</strong></div>
            <button className="pa-metric" onClick={() => { setFilter("pending"); setTab("businesses"); }}><span className="pa-k">awaiting_approval</span><strong className={`pa-v ${pending.length ? "pa-amber" : ""}`}>{pending.length}</strong></button>
          </section>

          <section className="pa-panel">
            <h2><span>attention</span><em>{pending.length + suspended.length + dormant.length}</em></h2>
            {pending.length + suspended.length + dormant.length === 0 ? <p className="pa-empty">queue empty. nothing needs you.</p> : (<>
              {pending.map((b) => <button key={b.id} className="pa-q" onClick={() => openBiz(b)}><span className="pa-led warn" /><span><strong>{b.name}</strong><small>approval pending · registered {ago(b.createdAt)}</small></span><ChevronRight size={16} /></button>)}
              {suspended.map((b) => <button key={b.id} className="pa-q" onClick={() => openBiz(b)}><span className="pa-led bad" /><span><strong>{b.name}</strong><small>suspended</small></span><ChevronRight size={16} /></button>)}
              {dormant.map((b) => <button key={b.id} className="pa-q" onClick={() => openBiz(b)}><span className="pa-led idle" /><span><strong>{b.name}</strong><small>{b.lastSaleAt ? `no sale since ${ago(b.lastSaleAt)}` : "no sales recorded yet"}</small></span><ChevronRight size={16} /></button>)}
            </>)}
          </section>

          {top.length > 0 && (
            <section className="pa-panel">
              <h2><span>sales_30d by business</span></h2>
              {top.map((b) => (
                <button key={b.id} className="pa-bar" onClick={() => openBiz(b)}>
                  <span className="pa-bar-name">{b.name}</span>
                  <span className="pa-bar-val">{kes(b.sales30dTotal)}</span>
                  <span className="pa-bar-track"><i style={{ width: `${Math.max(2, (Number(b.sales30dTotal) / topMax) * 100)}%` }} /></span>
                </button>))}
            </section>)}

          <section className="pa-panel">
            <h2><span>audit tail</span><button className="pa-link" onClick={() => setTab("activity")}>all</button></h2>
            {audit.length === 0 ? <p className="pa-empty">no events yet.</p> : audit.slice(0, 5).map((a) => (
              <div key={a.id} className="pa-log"><time>{new Date(a.createdAt).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit", hour12: false })}</time><span><strong>{a.action.replace(/[._]/g, " ")}</strong><small>{nameOf(a.businessId) || "platform"} · {a.adminName}</small></span></div>))}
          </section>
        </>)}

        {tab === "businesses" && (<>
          <div className="pa-search"><Search size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="filter: name, owner, email" aria-label="Search" /></div>
          <div className="pa-seg" role="tablist">
            {(["all", "pending", "active", "suspended"] as const).map((f) => <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>{f === "pending" ? "waiting" : f}<b>{counts[f]}</b></button>)}
          </div>
          <section className="pa-panel pa-flush">
            {list.length === 0 ? <p className="pa-empty">no match.</p> : list.map((b) => (
              <button key={b.id} className="pa-biz" onClick={() => openBiz(b)}>
                <span className={`pa-led ${status(b) === "active" ? "ok" : status(b) === "pending" ? "warn" : "bad"}`} />
                <span className="pa-biz-main"><strong>{b.name}</strong><small>{b.ownerName ?? "no owner"} · {b.businessType === b.package ? b.package : `${b.businessType} · ${b.package}`}</small></span>
                <span className="pa-biz-side"><b>{kes(b.sales30dTotal)}</b><small>{ago(b.lastSaleAt)}</small></span>
              </button>))}
          </section>
        </>)}

        {tab === "activity" && (<>
          <section className="pa-panel pa-flush">
            <h2><span>audit log</span><em>{audit.length}</em></h2>
            {audit.length === 0 ? <p className="pa-empty">no events yet.</p> : audit.map((a) => (
              <div key={a.id} className="pa-log pa-log-full"><time>{new Date(a.createdAt).toLocaleString("en-KE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}</time><span><strong>{a.action.replace(/[._]/g, " ")}</strong><small>{nameOf(a.businessId) || "platform"} · {a.adminName}</small>{a.reason && <em>{a.reason}</em>}</span></div>))}
          </section>
        </>)}

        {tab === "console" && <div className="pa-paper"><PlatformAdmin /></div>}
      </div>

      <nav className="pa-nav" aria-label="Sections">
        {([["home", "overview", Home], ["businesses", "tenants", Building2], ["activity", "audit", Activity], ["console", "console", LayoutGrid]] as const).map(([id, label, Icon]) => (
          <button key={id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}><Icon size={22} strokeWidth={1.8} /><span>{label}</span></button>))}
      </nav>

      {open && (
        <div className="pa-sheet-wrap" onClick={() => setOpen(null)}>
          <div className="pa-sheet" role="dialog" aria-label={open.name} onClick={(e) => e.stopPropagation()}>
            <div className="pa-sheet-head"><div><h2>{open.name}</h2><small>{open.ownerName ?? "no owner"}{open.ownerEmail ? ` · ${open.ownerEmail}` : ""}</small></div><button className="pa-icon" onClick={() => setOpen(null)} aria-label="Close"><X size={18} /></button></div>
            <dl className="pa-kv">
              <div><dt>state</dt><dd><span className={`pa-led ${status(open) === "active" ? "ok" : status(open) === "pending" ? "warn" : "bad"}`} /> {STATUS_LABEL[status(open)].toLowerCase()}</dd></div>
              <div><dt>package</dt><dd>{open.package}</dd></div>
              <div><dt>sales_30d</dt><dd>{kes(open.sales30dTotal)} <small>({open.sales30dCount})</small></dd></div>
              <div><dt>sales_all</dt><dd>{kes(open.salesTotal)} <small>({open.salesCount})</small></dd></div>
              <div><dt>last_sale</dt><dd>{ago(open.lastSaleAt)}</dd></div>
              <div><dt>users / products</dt><dd>{open.users} / {open.products}</dd></div>
              <div><dt>registered</dt><dd>{ago(open.createdAt)}</dd></div>
            </dl>
            {error && <p className="pa-error" role="alert">{error}</p>}

            {act ? (
              <form onSubmit={runAct} className="pa-form">
                <h3>{ACT_LABEL[act]}</h3>
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (kept in the activity log)" required rows={3} />
                <div className="pa-two"><button type="button" className="pa-btn" onClick={() => setAct(null)}>Back</button><button className={`pa-btn ${act === "reject" || act === "suspend" ? "pa-btn-danger" : "pa-btn-primary"}`} disabled={busy}>{busy ? "Working…" : `Confirm ${ACT_LABEL[act].toLowerCase()}`}</button></div>
              </form>
            ) : (<>
              <div className="pa-actions">
                {open.approvalStatus === "pending" && <><button className="pa-btn pa-btn-primary" onClick={() => setAct("approve")}>Approve</button><button className="pa-btn pa-btn-danger" onClick={() => setAct("reject")}>Reject</button></>}
                {open.approvalStatus === "approved" && (open.isActive ? <button className="pa-btn pa-btn-danger" onClick={() => setAct("suspend")}>Suspend</button> : <button className="pa-btn pa-btn-primary" onClick={() => setAct("reactivate")}>Reactivate</button>)}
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
                  <button className="pa-btn pa-btn-primary" disabled={busy}>{busy ? "Saving…" : "Save features"}</button>
                </>)}
              </form>
            </>)}
          </div>
        </div>)}
    </div>
  );
}
