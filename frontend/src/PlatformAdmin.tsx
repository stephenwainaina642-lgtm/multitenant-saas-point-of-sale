import PasswordInput from "./PasswordInput";
import "./platform-admin.css";
import PlatformAssistant from "./PlatformAssistant";
import { Building2, LayoutDashboard, Sparkles, CreditCard, FileText, KeyRound, Layers, Mail, ScrollText, Trash2, TrendingUp, Wrench, Zap, type LucideIcon } from "lucide-react";
import { AreaChart, Bars, CHART, CountUp, Donut } from "./PlatformCharts";
import { useCallback, useEffect, useState } from "react";
import { apiRequest, SESSION_MARKER } from "./api/client";
import { money } from "./money";
import PlatformQuotes from "./PlatformQuotes";
import { RevenueTab } from "./PlatformRevenue";
import { OperationsTab } from "./PlatformOperations";
import { LicencesTab } from "./PlatformLicences";
import { AutomationTab, PaymentsTab, PlansTab, StatusBadge, SubscriptionPanel, type SubSummary } from "./PlatformBilling";

type Biz = {
  approvalStatus: "approved" | "pending" | "rejected";
  id: string; name: string; businessType: string; isActive: boolean; createdAt: string; ownerName: string | null; ownerEmail: string | null;
  package: "retail" | "hotel"; modules: string[];
  deletedAt?: string | null;
  users: number; products: number; salesCount: number; salesTotal: string; sales30dCount: number; sales30dTotal: string; lastSaleAt: string | null;
};
type Invite = { id: string; package: "retail" | "hotel" | null; email: string; businessName: string | null; note: string | null; autoApprove: boolean; offer?: { plan: string; billingCycle: string; startMode: string; agreedPrice: number; trialDays: number | null } | null; status: "active" | "used" | "expired" | "cancelled" | "locked"; createdAt: string; expiresAt: string; usedAt: string | null };
type Overview = { totals: { businesses: number; pending: number; suspended: number; activeLast30Days: number; users: number }; businesses: Biz[]; deleted: Biz[] };
type Audit = { id: string; action: string; businessId: string | null; reason: string; adminName: string; createdAt: string };
type Dialog = { kind: "suspend" | "reactivate" | "reset" | "approve" | "reject" | "delete" | "restore" | "erase"; biz: Biz } | null;
const PKG_LABEL = { retail: "Retail", hotel: "Hotel & restaurant" } as const;
const PKG_DEFAULT: Record<string, string[]> = { retail: ["purchasing", "documents", "layby", "loyalty", "expenses", "shifts", "branches", "mpesa", "employees"], hotel: ["tables", "rooms", "purchasing", "documents", "loyalty", "expenses", "shifts", "branches", "mpesa", "employees"] };
const MODULE_LABEL: Record<string, string> = { tables: "Tables & orders", rooms: "Rooms & stays", purchasing: "Suppliers & purchases", documents: "Quotations & invoices", layby: "Lay-by", loyalty: "Loyalty points", etims: "KRA eTIMS", pharmacy: "Pharmacy", assistant: "AI voice assistant", payroll: "Payroll & salary payouts", supermarket: "Supermarket pack", expenses: "Expenses", shifts: "Shifts & cash-up", branches: "Multiple branches", mpesa: "M-PESA statement", employees: "Staff & roles" };
type Created = { email: string; link: string; pin: string; expiresAt: string };

const KEY = "platform_token";
/** "today", "3 days ago", "2 months ago": how long since a business registered. */
const ago = (iso: string) => {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (days < 1) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  return months < 12 ? `${months} month${months === 1 ? "" : "s"} ago` : `${Math.floor(months / 12)} year${months >= 24 ? "s" : ""} ago`;
};
const kes = (v: string | number) => money(v);
const day = (v: string | null) => (v ? new Date(v).toLocaleDateString("en-KE", { day: "2-digit", month: "short", year: "numeric" }) : "never");
const when = (v: string) => new Date(v).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" });
const msg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

const card: React.CSSProperties = { background: "#fff", border: "1px solid #dfe7e1", borderRadius: 12, padding: 16 };
const input: React.CSSProperties = { padding: "10px 12px", border: "1px solid #cfd9d2", borderRadius: 8, fontSize: 14, width: "100%", boxSizing: "border-box" };
const primary: React.CSSProperties = { padding: "10px 14px", border: 0, borderRadius: 8, background: "#176b4d", color: "#fff", fontWeight: 700, cursor: "pointer" };
const small: React.CSSProperties = { padding: "5px 9px", border: "1px solid #cfd9d2", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 12 };

const needsName = (k?: string) => k === "erase";
type TabId = "overview" | "assistant" | "businesses" | "plans" | "payments" | "revenue" | "operations" | "licences" | "automation" | "deleted" | "invites" | "quotes" | "audit";
const NAV: { group: string; items: [TabId, string, LucideIcon][] }[] = [
  { group: "Overview", items: [["overview", "Overview", LayoutDashboard], ["assistant", "Assistant", Sparkles]] },
  { group: "Customers", items: [["businesses", "Businesses", Building2], ["invites", "Invitations", Mail], ["quotes", "Quotations", FileText]] },
  { group: "Money", items: [["plans", "Plans", Layers], ["payments", "Payments", CreditCard], ["revenue", "Revenue", TrendingUp]] },
  { group: "Operations", items: [["operations", "Support and jobs", Wrench], ["licences", "Licences", KeyRound], ["automation", "Automation", Zap]] },
  { group: "Records", items: [["deleted", "Deleted", Trash2], ["audit", "Admin activity", ScrollText]] },
];
const TAB_META: Record<TabId, { title: string; about: string }> = {
  overview: { title: "Overview", about: "" },
  assistant: { title: "Assistant", about: "Ask for any report or give a command, by typing or speaking. It confirms with you before changing anything." },
  businesses: { title: "Businesses", about: "Every shop, hotel and pharmacy on the platform: approve, suspend, change features." },
  invites: { title: "Invitations", about: "Invite a new business and set its package, plan and price up front." },
  quotes: { title: "Quotations", about: "Quotes for installation and training, from draft to accepted." },
  plans: { title: "Plans", about: "What you sell, and how many businesses are on each plan." },
  payments: { title: "Payments", about: "Subscription payments waiting for you and the full payment history." },
  revenue: { title: "Revenue", about: "Monthly recurring revenue, money collected and what renews soon." },
  operations: { title: "Support and jobs", about: "Support tickets, installations and trainings, and the health of integrations." },
  licences: { title: "Licences", about: "Desktop licences issued to shops and the devices they are bound to." },
  automation: { title: "Automation", about: "Scheduled jobs that run by themselves, and when they last ran." },
  deleted: { title: "Deleted businesses", about: "Hidden businesses. Restore one, or erase it for good." },
  audit: { title: "Admin activity", about: "Everything done in this console, who did it and why." },
};

export default function PlatformAdmin() {
  const [token, setToken] = useState(() => { try { return sessionStorage.getItem(KEY) || ""; } catch { return ""; } });
  const [admin, setAdmin] = useState("");
  const [data, setData] = useState<Overview | null>(null);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [tab, setTab] = useState<TabId>("overview");
  const [invites, setInvites] = useState<Invite[]>([]);
  const [subs, setSubs] = useState<Record<string, SubSummary>>({});
  const [subOf, setSubOf] = useState<Biz | null>(null);
  const blankInv = { email: "", businessName: "", note: "", autoApprove: true, package: "retail", planId: "", billingCycle: "monthly", startMode: "pending", agreedPrice: "", trialDays: "" };
  const [inv, setInv] = useState(blankInv);
  const [invPlans, setInvPlans] = useState<{ id: string; name: string; monthlyPrice: number | null; annualPrice: number | null; oneTimePrice: number | null; trialDays: number; archived: boolean; isActive: boolean }[]>([]);
  useEffect(() => { if (tab === "invites" && token) apiRequest<typeof invPlans>("/platform/plans", { token }).then((r) => setInvPlans((r.data ?? []).filter((p) => !p.archived && p.isActive))).catch(() => undefined); }, [tab, token]);
  const [apv, setApv] = useState<{ package: "retail" | "hotel"; modules: string[] } | null>(null);
  const [plan, setPlan] = useState<{ biz: Biz; package: "retail" | "hotel"; modules: string[] } | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [revoking, setRevoking] = useState<Invite | null>(null);
  const [search, setSearch] = useState("");
  const [pkgFilter, setPkgFilter] = useState<"all" | "retail" | "hotel">("all");
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [reason, setReason] = useState("");
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [form, setForm] = useState({ email: "", password: "", code: "" });

  const [rev, setRev] = useState<{ monthly: { m: string; total: number }[]; summary: { mrr: number; collected: number; pendingCount: number; payingCustomers: number } } | null>(null);
  useEffect(() => { if (token) apiRequest<NonNullable<typeof rev>>("/platform/revenue", { token }).then((r) => setRev(r.data ?? null)).catch(() => setRev(null)); }, [token]);
  const load = useCallback(async (t: string) => {
    try {
      const [o, a, me, iv, sb] = await Promise.all([
        apiRequest<Overview>("/platform/overview", { token: t }),
        apiRequest<Audit[]>("/platform/audit", { token: t }),
        apiRequest<{ name: string }>("/platform/me", { token: t }),
        apiRequest<Invite[]>("/platform/invites", { token: t }),
        apiRequest<SubSummary[]>("/platform/subscriptions", { token: t }),
      ]);
      setInvites(iv.data ?? []);
      setSubs(Object.fromEntries((sb.data ?? []).map((x) => [x.businessId, x])));
      setData(o.data ?? null); setAudit(a.data ?? []); setAdmin(me.data?.name ?? ""); setError("");
    } catch (e) { setError(msg(e)); }
  }, []);
  useEffect(() => { if (token) void load(token); }, [token, load]);

  async function signIn(ev: React.FormEvent) {
    ev.preventDefault(); setBusy(true); setError("");
    try {
      await apiRequest("/platform/login", { method: "POST", body: form });
      sessionStorage.setItem(KEY, SESSION_MARKER); setToken(SESSION_MARKER); setForm({ email: "", password: "", code: "" });
    } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  }
  async function signOut() { try { await apiRequest("/platform/logout", { method: "POST" }); } catch { /* the cookie expires on its own */ } try { sessionStorage.removeItem(KEY); } catch { /* ignore */ } setToken(""); setData(null); window.location.hash = ""; window.location.reload(); }

  async function createInvite(ev: React.FormEvent) {
    ev.preventDefault(); setBusy(true); setError("");
    try {
      const r = await apiRequest<{ email: string; token: string; pin: string; expiresAt: string }>("/platform/invites", { method: "POST", token, body: { ...inv, planId: inv.planId || undefined, agreedPrice: inv.agreedPrice === "" ? undefined : Number(inv.agreedPrice), trialDays: inv.trialDays === "" ? undefined : Number(inv.trialDays) } });
      if (r.data) setCreated({ email: r.data.email, link: `${window.location.origin}/#join=${r.data.token}`, pin: r.data.pin, expiresAt: r.data.expiresAt });
      setInv(blankInv); await load(token);
    } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  }
  /** Approve with the package and features chosen right in the approval box. */
  const openApprove = (b: Biz) => { setDialog({ kind: "approve", biz: b }); setApv({ package: b.package, modules: b.modules }); setReason(""); setError(""); };
  async function applyPlan(b: Biz, pkg: "retail" | "hotel", mods: string[]) {
    const order = Object.keys(MODULE_LABEL);
    if (pkg !== b.package) await apiRequest(`/platform/businesses/${b.id}/package`, { method: "POST", token, body: { package: pkg, reason } });
    const current = pkg !== b.package ? PKG_DEFAULT[pkg]! : b.modules;
    const wanted = order.filter((m) => mods.includes(m));
    if (wanted.join() !== order.filter((m) => current.includes(m)).join()) await apiRequest(`/platform/businesses/${b.id}/modules`, { method: "POST", token, body: { modules: wanted, reason } });
  }
  async function savePlan(ev: React.FormEvent) {
    ev.preventDefault(); if (!plan) return; setBusy(true); setError("");
    try {
      const b = plan.biz;
      const order = Object.keys(MODULE_LABEL);
      if (plan.package !== b.package) await apiRequest(`/platform/businesses/${b.id}/package`, { method: "POST", token, body: { package: plan.package, reason } });
      const current = plan.package !== b.package ? PKG_DEFAULT[plan.package]! : b.modules;
      const wanted = order.filter((m) => plan.modules.includes(m));
      if (wanted.join() !== order.filter((m) => current.includes(m)).join()) await apiRequest(`/platform/businesses/${b.id}/modules`, { method: "POST", token, body: { modules: wanted, reason } });
      setPlan(null); setReason(""); await load(token);
    } catch (e) { setError(msg(e)); await load(token); } finally { setBusy(false); }
  }
  async function revoke(ev: React.FormEvent) {
    ev.preventDefault(); if (!revoking) return; setBusy(true); setError("");
    try { await apiRequest(`/platform/invites/${revoking.id}/revoke`, { method: "POST", token, body: { reason } }); setRevoking(null); setReason(""); await load(token); }
    catch (e) { setError(msg(e)); } finally { setBusy(false); }
  }
  const copy = (text: string) => { void navigator.clipboard?.writeText(text); };

  async function confirm(ev: React.FormEvent) {
    ev.preventDefault(); if (!dialog) return; setBusy(true); setError("");
    const path = dialog.kind === "reset" ? "reset-owner" : dialog.kind;
    try {
      const r = await apiRequest<{ method?: string; ownerEmail?: string; temporaryPassword?: string | null }>(`/platform/businesses/${dialog.biz.id}/${path}`, { method: "POST", token, body: needsName(dialog.kind) ? { reason, confirmName } : { reason } });
      if (dialog.kind === "reset") {
        setResult(r.data?.temporaryPassword
          ? `Temporary password for ${r.data.ownerEmail}: ${r.data.temporaryPassword}\nShown only once. Give it to the owner; they are signed out everywhere and should change it after signing in.`
          : `A reset link was e-mailed to ${r.data?.ownerEmail}.`);
      } else setResult("");
      if (dialog.kind === "approve" && apv) await applyPlan(dialog.biz, apv.package, apv.modules);
      setDialog(null); setApv(null); setReason(""); setConfirmName(""); await load(token);
    } catch (e) { setError(msg(e)); await load(token); } finally { setBusy(false); }
  }

  const wrap: React.CSSProperties = { maxWidth: 1400, margin: "0 auto", padding: "24px 16px", fontFamily: "\"Manrope Variable\", Manrope, system-ui, sans-serif", color: "#1d2b22" };

  if (!token) {
    return (
      <main className="pa" style={{ ...wrap, maxWidth: 420, paddingTop: 80 }}>
        <div style={card}>
          <p style={{ margin: 0, fontSize: 11, letterSpacing: 1.2, color: "#6b7a70", fontWeight: 700 }}>NEXAPOS PLATFORM</p>
          <h1 style={{ margin: "6px 0 16px", fontSize: 22 }}>Platform sign-in</h1>
          <form onSubmit={signIn} style={{ display: "grid", gap: 10 }}>
            <input style={input} type="email" placeholder="Admin e-mail" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="username" required />
            <PasswordInput style={input} placeholder="Password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="current-password" required />
            <input style={input} inputMode="numeric" pattern="\d{6}" maxLength={6} placeholder="6-digit authenticator code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.replace(/\D/g, "") })} autoComplete="one-time-code" required />
            {error && <p style={{ margin: 0, color: "#b3412f", fontSize: 13 }}>{error}</p>}
            <button style={primary} disabled={busy}>{busy ? "Please wait..." : "Sign in"}</button>
          </form>
        </div>
      </main>
    );
  }

  const rows = (data?.businesses ?? []).filter((b) => (pkgFilter === "all" || b.package === pkgFilter) && `${b.name} ${b.ownerName} ${b.ownerEmail}`.toLowerCase().includes(search.toLowerCase()));
  const all = data?.businesses ?? [];
  const perPackage = { retail: all.filter((b) => b.package === "retail").length, hotel: all.filter((b) => b.package === "hotel").length };
  return (
    <main className="pa" style={wrap}>
      <div className="pa-shell">
        <aside className="pa-side">
          <div className="pa-brand"><span className="pa-mark">n</span><span><strong>nexaPOS</strong><small>Platform console</small></span></div>
          <nav className="pa-nav" aria-label="Sections">
            {NAV.map((g) => (
              <div key={g.group} className="pa-group">
                <span className="pa-group-name">{g.group}</span>
                {g.items.map(([id, label, Icon]) => (
                  <button key={id} className={tab === id ? "pa-item on" : "pa-item"} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
                    <Icon size={17} strokeWidth={1.9} /><span>{label}</span>
                    {id === "deleted" && !!data?.deleted?.length && <b>{data.deleted.length}</b>}
                    {id === "businesses" && !!data?.totals.pending && <b className="gold">{data.totals.pending}</b>}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="pa-me"><span className="pa-avatar">{(admin || "?").slice(0, 1).toUpperCase()}</span><span><strong>{admin}</strong><small>Platform owner</small></span><button className="pa-out" onClick={signOut}>Sign out</button></div>
        </aside>

        <div className="pa-content">
      {tab !== "overview" && <header className="pa-head"><div><h1>{TAB_META[tab].title}</h1><p>{TAB_META[tab].about}</p></div></header>}
      {error && <p style={{ color: "#b3412f" }}>{error}</p>}
      {result && <pre style={{ ...card, background: "#fff7e0", whiteSpace: "pre-wrap", margin: "12px 0" }}>{result} <button style={small} onClick={() => setResult("")}>Dismiss</button></pre>}
      {tab === "overview" && (() => {
        const sales30 = all.reduce((n, b) => n + Number(b.sales30dTotal || 0), 0);
        const st = { active: all.filter((b) => b.approvalStatus === "approved" && b.isActive).length, pending: all.filter((b) => b.approvalStatus === "pending").length, suspended: all.filter((b) => b.approvalStatus === "approved" && !b.isActive).length };
        const top = [...all].sort((a, b) => Number(b.sales30dTotal) - Number(a.sales30dTotal)).filter((b) => Number(b.sales30dTotal) > 0).slice(0, 5);
        const hour = new Date().getHours();
        const months = (rev?.monthly ?? []).slice(-12).map((x) => ({ label: new Date(`${x.m}-01T12:00:00Z`).toLocaleDateString("en-KE", { month: "short" }), value: Number(x.total) }));
        return (<>
          <section className="pa-hero">
            <div className="pa-hero-text">
              <p className="pa-hero-hi">{hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"}{admin ? `, ${admin}` : ""}</p>
              <p className="pa-hero-label">Sales processed across every business, last 30 days</p>
              <strong className="pa-hero-n"><CountUp value={sales30} format={(n) => kes(n)} /></strong>
              <button className="pa-hero-ask" onClick={() => setTab("assistant")}><Sparkles size={16} /> Ask the assistant</button>
              <div className="pa-hero-row">
                <span><b>{data?.totals.businesses ?? 0}</b> businesses</span>
                <span><b>{data?.totals.activeLast30Days ?? 0}</b> active this month</span>
                <span><b>{data?.totals.users ?? 0}</b> people using it</span>
              </div>
            </div>
            <div className="pa-hero-chart"><p>Money collected, by month</p><AreaChart data={months} /></div>
          </section>
          {st.pending > 0 && (
            <section className="pc-card pa-pending">
              <h3>Waiting for your approval ({st.pending})</h3>
              {all.filter((b) => b.approvalStatus === "pending").map((b) => (
                <div className="pa-pend-row" key={b.id}>
                  <div><strong>{b.name}</strong><small>{b.ownerName} &middot; {b.ownerEmail} &middot; {ago(b.createdAt)}</small></div>
                  <button className="pa-btn primary" onClick={() => openApprove(b)}>Approve</button>
                  <button className="pa-btn" onClick={() => { setDialog({ kind: "reject", biz: b }); setReason(""); setError(""); }}>Reject</button>
                </div>
              ))}
            </section>
          )}
          <section className="pa-kpis">
            {([["Monthly recurring revenue", rev?.summary ? kes(rev.summary.mrr) : "–", ""], ["Paying customers", rev?.summary?.payingCustomers ?? "–", ""], ["Waiting for approval", st.pending, st.pending ? "gold" : ""], ["Payments to review", rev?.summary?.pendingCount ?? "–", rev?.summary?.pendingCount ? "gold" : ""], ["Suspended", st.suspended, st.suspended ? "rose" : ""]] as const).map(([l, v, tone]) => (
              <div key={l} className={`pa-kpi ${tone}`}><span>{l}</span><strong>{v}</strong></div>
            ))}
          </section>
          <section className="pa-charts">
            <div className="pc-card"><h3>Business status</h3><Donut centre={all.length} caption="businesses" slices={[{ label: "Active", value: st.active, color: CHART.green }, { label: "Waiting for approval", value: st.pending, color: CHART.gold }, { label: "Suspended", value: st.suspended, color: CHART.rose }]} /></div>
            <div className="pc-card"><h3>Packages</h3><Donut centre={perPackage.retail + perPackage.hotel} caption="in use" slices={[{ label: "Retail", value: perPackage.retail, color: CHART.green }, { label: "Hotel & restaurant", value: perPackage.hotel, color: CHART.mint }]} /></div>
            <div className="pc-card"><h3>Top businesses, last 30 days</h3><Bars rows={top.map((b) => ({ label: b.name, value: Number(b.sales30dTotal) }))} empty="No sales in the last 30 days." /></div>
          </section>
          <section className="pc-card pa-feed">
            <h3>Recent activity</h3>
            {audit.length === 0 ? <p className="pc-empty">Nothing has been done in this console yet.</p> : audit.slice(0, 6).map((a) => (
              <div key={a.id} className="pa-feed-row"><time>{when(a.createdAt)}</time><span><strong>{a.action.replace(/[._]/g, " ")}</strong>{a.reason && <em>{a.reason}</em>}</span><small>{a.adminName}</small></div>
            ))}
          </section>
        </>);
      })()}
      {tab === "businesses" && (
        <div className="pa-tabs" style={{ marginBottom: 14 }}>
          <input style={{ ...input, maxWidth: 320 }} placeholder="Search name or owner" aria-label="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select aria-label="Filter by package" style={{ ...input, width: "auto" }} value={pkgFilter} onChange={(e) => setPkgFilter(e.target.value as "all" | "retail" | "hotel")}><option value="all">All packages</option><option value="retail">Retail only</option><option value="hotel">Hotel only</option></select>
        </div>)}

      {tab === "overview" ? null : tab === "assistant" ? <PlatformAssistant token={token} onAction={() => void load(token)} /> : tab === "businesses" ? (
        <div style={{ ...card, padding: 0, overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead><tr style={{ textAlign: "left", background: "#f4f8f5" }}>{["Business", "Owner", "Usage", "Sales", "Package", "Status", "Actions"].map((h) => <th key={h} style={{ padding: "10px 12px", whiteSpace: "nowrap" }}>{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.id} style={{ borderTop: "1px solid #e8eee9", verticalAlign: "top" }}>
                  <td style={{ padding: "10px 12px" }}><strong>{b.name}</strong><br /><small style={{ color: "#6b7a70" }}>{b.businessType} &middot; registered {day(b.createdAt)}<br />{ago(b.createdAt)}</small></td>
                  <td style={{ padding: "10px 12px" }}>{b.ownerName}<br /><small style={{ color: "#6b7a70", wordBreak: "break-all" }}>{b.ownerEmail}</small></td>
                  <td style={{ padding: "10px 12px", whiteSpace: "nowrap" }}>{b.users} {b.users === 1 ? "user" : "users"}<br /><small style={{ color: "#6b7a70" }}>{b.products} products<br />{b.salesCount} sales</small></td>
                  <td style={{ padding: "10px 12px", whiteSpace: "nowrap" }}><strong>{kes(b.salesTotal)}</strong><br /><small style={{ color: "#6b7a70" }}>Last 30 days: {kes(b.sales30dTotal)} ({b.sales30dCount})<br />Last sale: {day(b.lastSaleAt)}</small></td>
                  <td style={{ padding: "10px 12px" }}><strong>{PKG_LABEL[b.package]}</strong>
                    <div className="pa-chips" title={b.modules.map((m) => MODULE_LABEL[m] ?? m).join(", ")}>
                      {b.modules.slice(0, 2).map((m) => <span key={m} className={m === "supermarket" ? "pa-chip hot" : "pa-chip"}>{MODULE_LABEL[m] ?? m}</span>)}
                      {b.modules.length > 2 && <span className="pa-chip more">+{b.modules.length - 2} more</span>}
                      {b.modules.length === 0 && <span className="pa-chip more">No extras</span>}
                    </div></td>
                  <td style={{ padding: "10px 12px" }}>{(() => { const st = !b.isActive ? ["Suspended", "#fde8e4", "#b3412f"] : b.approvalStatus === "pending" ? ["Awaiting approval", "#fff3d6", "#8a5a00"] : b.approvalStatus === "rejected" ? ["Rejected", "#fde8e4", "#b3412f"] : ["Active", "#e3f4e9", "#176b4d"]; return <span style={{ padding: "2px 8px", borderRadius: 99, fontSize: 11, background: st[1], color: st[2], whiteSpace: "nowrap" }}>{st[0]}</span>; })()}
                    <div style={{ marginTop: 6 }}>{subs[b.id] ? <><StatusBadge status={subs[b.id]!.status} /><br /><small style={{ color: "#6b7a70" }}>{subs[b.id]!.planName}{subs[b.id]!.currentPeriodEnd ? ` · to ${day(subs[b.id]!.currentPeriodEnd)}` : ""}</small></> : <small style={{ color: "#6b7a70" }}>No plan (unlimited)</small>}</div></td>
                  <td style={{ padding: "10px 12px", minWidth: 190 }}>
                    <div className="pa-actions">
                      {b.approvalStatus !== "approved"
                        ? <button className="pa-btn primary" onClick={() => openApprove(b)}>Approve</button>
                        : <button className="pa-btn" onClick={() => { setPlan({ biz: b, package: b.package, modules: b.modules }); setReason(""); setError(""); }}>Package</button>}
                      <button className="pa-btn" onClick={() => setSubOf(b)}>Subscription</button>
                      <details className="pa-more"><summary>More</summary>
                        <div className="pa-more-list">
                          {b.approvalStatus !== "approved" && <button onClick={() => { setPlan({ biz: b, package: b.package, modules: b.modules }); setReason(""); setError(""); }}>Package</button>}
                          {b.approvalStatus !== "rejected" && <button onClick={() => { setDialog({ kind: "reject", biz: b }); setReason(""); setError(""); }}>Reject</button>}
                          <button onClick={() => { setDialog({ kind: b.isActive ? "suspend" : "reactivate", biz: b }); setReason(""); setError(""); }}>{b.isActive ? "Suspend" : "Reactivate"}</button>
                          <button onClick={() => { setDialog({ kind: "reset", biz: b }); setReason(""); setError(""); }}>Reset owner</button>
                          <button className="danger" onClick={() => { setDialog({ kind: "delete", biz: b }); setReason(""); setConfirmName(""); setError(""); }}>Delete</button>
                        </div>
                      </details>
                    </div>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={7} style={{ padding: 20, textAlign: "center", color: "#6b7a70" }}>No businesses found.</td></tr>}
            </tbody>
          </table>
        </div>
      ) : tab === "deleted" ? (
        <div style={{ ...card, padding: 0, overflowX: "auto" }}>
          <p style={{ margin: 0, padding: "12px 14px", fontSize: 13, color: "#52625a" }}>Deleted businesses are hidden: nobody can sign in to them, but nothing has been removed yet. Restore one to bring it back, or erase it forever to remove it and all of its data from the database.</p>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead><tr style={{ textAlign: "left", background: "#f4f8f5" }}>{["Business", "Owner", "Held", "Deleted", "Actions"].map((h) => <th key={h} style={{ padding: "10px 12px", whiteSpace: "nowrap" }}>{h}</th>)}</tr></thead>
            <tbody>
              {(data?.deleted ?? []).map((b) => (
                <tr key={b.id} style={{ borderTop: "1px solid #e8eee9", verticalAlign: "top" }}>
                  <td style={{ padding: "10px 12px" }}><strong>{b.name}</strong><br /><small style={{ color: "#6b7a70" }}>{b.businessType} &middot; registered {day(b.createdAt)}</small></td>
                  <td style={{ padding: "10px 12px" }}>{b.ownerName}<br /><small style={{ color: "#6b7a70", wordBreak: "break-all" }}>{b.ownerEmail}</small></td>
                  <td style={{ padding: "10px 12px", whiteSpace: "nowrap" }}>{b.users} {b.users === 1 ? "user" : "users"}<br /><small style={{ color: "#6b7a70" }}>{b.products} products<br />{b.salesCount} sales &middot; {kes(b.salesTotal)}</small></td>
                  <td style={{ padding: "10px 12px", whiteSpace: "nowrap" }}>{day(b.deletedAt ?? null)}<br /><small style={{ color: "#6b7a70" }}>{ago(b.deletedAt ?? b.createdAt)}</small></td>
                  <td style={{ padding: "10px 12px", minWidth: 190 }}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      <button style={{ ...small, background: "#176b4d", color: "#fff", borderColor: "#176b4d", fontWeight: 700 }} onClick={() => { setDialog({ kind: "restore", biz: b }); setReason(""); setConfirmName(""); setError(""); }}>Restore</button>
                      <button style={{ ...small, color: "#b3412f", borderColor: "#e9b8ae", fontWeight: 700 }} onClick={() => { setDialog({ kind: "erase", biz: b }); setReason(""); setConfirmName(""); setError(""); }}>Erase forever</button>
                    </div>
                  </td>
                </tr>
              ))}
              {(data?.deleted ?? []).length === 0 && <tr><td colSpan={5} style={{ padding: 20, textAlign: "center", color: "#6b7a70" }}>No deleted businesses.</td></tr>}
            </tbody>
          </table>
        </div>
      ) : tab === "plans" ? (
        <PlansTab token={token} />
      ) : tab === "payments" ? (
        <PaymentsTab token={token} onChanged={() => void load(token)} />
      ) : tab === "revenue" ? (
        <RevenueTab token={token} />
      ) : tab === "operations" ? (
        <OperationsTab token={token} />
      ) : tab === "licences" ? (
        <LicencesTab token={token} />
      ) : tab === "automation" ? (
        <AutomationTab token={token} />
      ) : tab === "quotes" ? (
        <PlatformQuotes token={token} />
      ) : tab === "invites" ? (
        <div style={{ display: "grid", gap: 12 }}>
          <form onSubmit={createInvite} style={{ ...card, display: "grid", gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>Invite a client</h2>
            <p style={{ margin: 0, fontSize: 13, color: "#52625a" }}>Creates a single-use link (valid 7 days) that only works for this email address, plus a 6-digit PIN. Send the link and the PIN by different channels, for example the link by email and the PIN by phone.</p>
            <input style={input} type="email" placeholder="Client's email address" value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} required />
            <input style={input} placeholder="Business name (optional, they can change it)" value={inv.businessName} onChange={(e) => setInv({ ...inv, businessName: e.target.value })} maxLength={255} />
            <input style={input} placeholder="Note for yourself (optional)" value={inv.note} onChange={(e) => setInv({ ...inv, note: e.target.value })} maxLength={500} />
            <label style={{ fontSize: 13 }}>Package <select style={{ ...input, width: "auto" }} value={inv.package} onChange={(e) => setInv({ ...inv, package: e.target.value })}><option value="retail">Retail shop</option><option value="hotel">Hotel & restaurant</option></select></label>
            <label style={{ fontSize: 13, display: "grid", gap: 4 }}>Plan and price on the link (optional)
              <select style={input} value={inv.planId} onChange={(e) => setInv({ ...inv, planId: e.target.value })}>
                <option value="">No plan: they sign up with no subscription</option>
                {invPlans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            {inv.planId && (
              <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
                <label style={{ fontSize: 12, display: "grid", gap: 4 }}>Billing<select style={input} value={inv.billingCycle} onChange={(e) => setInv({ ...inv, billingCycle: e.target.value })}><option value="monthly">Monthly</option><option value="annual">Annual</option><option value="one_time">One-time licence</option></select></label>
                <label style={{ fontSize: 12, display: "grid", gap: 4 }}>Starts as<select style={input} value={inv.startMode} onChange={(e) => setInv({ ...inv, startMode: e.target.value })}><option value="pending">Waiting for first payment</option><option value="trial">Free trial</option><option value="complimentary">Complimentary</option></select></label>
                {inv.startMode === "trial" && <label style={{ fontSize: 12, display: "grid", gap: 4 }}>Trial days<input style={input} inputMode="numeric" placeholder="plan default" value={inv.trialDays} onChange={(e) => setInv({ ...inv, trialDays: e.target.value.replace(/\D/g, "") })} /></label>}
                {inv.startMode !== "complimentary" && <label style={{ fontSize: 12, display: "grid", gap: 4 }}>Agreed price (KES)<input style={input} inputMode="decimal" placeholder="plan price" value={inv.agreedPrice} onChange={(e) => setInv({ ...inv, agreedPrice: e.target.value.replace(/[^\d.]/g, "") })} /></label>}
              </div>
            )}
            <label style={{ fontSize: 13 }}><input type="checkbox" checked={inv.autoApprove} onChange={(e) => setInv({ ...inv, autoApprove: e.target.checked })} /> Approve the business automatically when they sign up (untick to review it first)</label>
            {error && <p style={{ margin: 0, color: "#b3412f", fontSize: 13 }}>{error}</p>}
            <div><button style={primary} disabled={busy}>{busy ? "Please wait..." : "Create invitation"}</button></div>
          </form>
          <div style={{ ...card, padding: 0, overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead><tr style={{ textAlign: "left", background: "#f4f8f5" }}>{["Client email", "Business", "Package and plan", "Created", "Expires", "Status", ""].map((h) => <th key={h} style={{ padding: "10px 12px" }}>{h}</th>)}</tr></thead>
              <tbody>
                {invites.map((i) => (
                  <tr key={i.id} style={{ borderTop: "1px solid #e8eee9" }}>
                    <td style={{ padding: "10px 12px" }}>{i.email}{i.note && <><br /><small style={{ color: "#6b7a70" }}>{i.note}</small></>}</td>
                    <td style={{ padding: "10px 12px" }}>{i.businessName || "—"}</td>
                    <td style={{ padding: "10px 12px" }}>{i.package ? PKG_LABEL[i.package] : "By business type"}{i.offer && <><br /><small style={{ color: "#176b4d" }}>{i.offer.plan}: {i.offer.startMode === "complimentary" ? "free" : `${money(i.offer.agreedPrice)}${i.offer.startMode === "trial" ? `, ${i.offer.trialDays}-day trial` : ""}`}</small></>}</td>
                    <td style={{ padding: "10px 12px", whiteSpace: "nowrap" }}>{day(i.createdAt)}</td>
                    <td style={{ padding: "10px 12px", whiteSpace: "nowrap" }}>{day(i.expiresAt)}</td>
                    <td style={{ padding: "10px 12px" }}>{{ active: "Waiting for the client", used: `Used ${day(i.usedAt)}`, expired: "Expired", cancelled: "Cancelled", locked: "Locked (wrong PINs)" }[i.status]}</td>
                    <td style={{ padding: "10px 12px" }}>{i.status === "active" || i.status === "locked" ? <button style={small} onClick={() => { setRevoking(i); setReason(""); setError(""); }}>Cancel</button> : null}</td>
                  </tr>
                ))}
                {invites.length === 0 && <tr><td colSpan={7} style={{ padding: 20, textAlign: "center", color: "#6b7a70" }}>No invitations yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div style={{ ...card, padding: 0, overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead><tr style={{ textAlign: "left", background: "#f4f8f5" }}>{["When", "Admin", "Action", "Business id", "Reason"].map((h) => <th key={h} style={{ padding: "10px 12px" }}>{h}</th>)}</tr></thead>
            <tbody>{audit.map((a) => <tr key={a.id} style={{ borderTop: "1px solid #e8eee9" }}><td style={{ padding: "10px 12px", whiteSpace: "nowrap" }}>{when(a.createdAt)}</td><td style={{ padding: "10px 12px" }}>{a.adminName}</td><td style={{ padding: "10px 12px" }}>{a.action}</td><td style={{ padding: "10px 12px" }}>{a.businessId}</td><td style={{ padding: "10px 12px" }}>{a.reason}</td></tr>)}
              {audit.length === 0 && <tr><td colSpan={5} style={{ padding: 20, textAlign: "center", color: "#6b7a70" }}>No admin actions yet.</td></tr>}</tbody>
          </table>
        </div>
      )}
      <p style={{ color: "#6b7a70", fontSize: 12 }}>Counts, dates and sale totals only. Customer details, individual sales and prices are never shown here.</p>

      {dialog && (
        <div role="dialog" aria-modal="true" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", display: "grid", placeItems: "center", padding: 16, zIndex: 50 }}>
          <form onSubmit={confirm} style={{ ...card, width: "100%", maxWidth: 440, display: "grid", gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>{dialog.kind === "suspend" ? "Suspend" : dialog.kind === "reactivate" ? "Reactivate" : dialog.kind === "approve" ? "Approve" : dialog.kind === "reject" ? "Reject" : dialog.kind === "delete" ? "Delete" : dialog.kind === "restore" ? "Restore" : dialog.kind === "erase" ? "Erase forever" : "Reset owner access for"} {dialog.biz.name}</h2>
            <p style={{ margin: 0, fontSize: 13, color: "#52625a" }}>
              {dialog.kind === "suspend" && "Its users are blocked straight away and see a suspended message. No data is deleted."}
              {dialog.kind === "reactivate" && "Its users can sign in and work again."}
              {dialog.kind === "approve" && "Its users can start using the system straight away. Choose the package and features it gets."}
              {dialog.kind === "reject" && "Its users are blocked and told the business was not approved. No data is deleted; you can approve it later."}
              {dialog.kind === "delete" && "Hides this business. Nobody can sign in to it, and it disappears from this list. Nothing is removed: you can restore it from the Deleted tab, or erase it forever there."}
              {dialog.kind === "restore" && "Brings the business back exactly as it was. Its users can sign in again."}
              {dialog.kind === "erase" && "Removes this business and ALL of its data (sales, products, customers, staff, settings) from the database. This cannot be undone. Take a database backup first."}
              {dialog.kind === "reset" && `Owner: ${dialog.biz.ownerEmail}. If e-mail is set up a reset link is sent; otherwise a one-time temporary password is shown to you.`}
            </p>
            {dialog.kind === "approve" && apv && (
              <div style={{ display: "grid", gap: 8, padding: 10, borderRadius: 12, background: "rgba(23,107,77,.07)" }}>
                <label style={{ fontSize: 13 }}>Package <select style={{ ...input, width: "auto" }} value={apv.package} onChange={(e) => { const p = e.target.value as "retail" | "hotel"; setApv({ package: p, modules: PKG_DEFAULT[p]! }); }}><option value="retail">Retail</option><option value="hotel">Hotel &amp; restaurant</option></select></label>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 2 }}>
                  {Object.entries(MODULE_LABEL).map(([m, label]) => <label key={m} style={{ fontSize: 13 }}><input type="checkbox" checked={apv.modules.includes(m)} onChange={(e) => setApv({ ...apv, modules: e.target.checked ? [...apv.modules, m] : apv.modules.filter((x) => x !== m) })} /> {label}</label>)}
                </div>
              </div>
            )}
            {needsName(dialog.kind) && <input style={input} placeholder={`Type the business name to confirm: ${dialog.biz.name}`} value={confirmName} onChange={(e) => setConfirmName(e.target.value)} autoComplete="off" aria-label="Type the business name to confirm" />}
            <textarea style={{ ...input, minHeight: 70 }} placeholder="Reason (required, recorded in the admin activity log)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required minLength={3} autoFocus />
            {error && <p style={{ margin: 0, color: "#b3412f", fontSize: 13 }}>{error}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}><button type="button" style={small} onClick={() => { setDialog(null); setApv(null); }}>Cancel</button><button style={{ ...primary, ...(dialog.kind === "delete" || dialog.kind === "erase" ? { background: "#b3412f", borderColor: "#b3412f" } : {}) }} disabled={busy || (needsName(dialog.kind) && confirmName.trim() !== dialog.biz.name.trim())}>{busy ? "Please wait..." : dialog.kind === "erase" ? "Erase forever" : dialog.kind === "delete" ? "Delete" : "Confirm"}</button></div>
          </form>
        </div>
      )}
      {plan && (
        <div role="dialog" aria-modal="true" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", display: "grid", placeItems: "center", padding: 16, zIndex: 50 }}>
          <form onSubmit={savePlan} style={{ ...card, width: "100%", maxWidth: 460, display: "grid", gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>Package for {plan.biz.name}</h2>
            <label style={{ fontSize: 13 }}>Package <select style={{ ...input, width: "auto" }} value={plan.package} onChange={(e) => { const p = e.target.value as "retail" | "hotel"; setPlan({ ...plan, package: p, modules: p === plan.biz.package ? plan.biz.modules : PKG_DEFAULT[p]! }); }}><option value="retail">Retail shop</option><option value="hotel">Hotel & restaurant</option></select></label>
            <fieldset style={{ border: "1px solid #dfe7e1", borderRadius: 8 }}><legend style={{ fontSize: 12, color: "#6b7a70" }}>Modules switched on ({plan.modules.length} of {Object.keys(MODULE_LABEL).length})</legend>
              <div style={{ display: "flex", gap: 6, padding: "2px 0 6px" }}><button type="button" style={small} onClick={() => setPlan({ ...plan, modules: Object.keys(MODULE_LABEL) })}>All on</button><button type="button" style={small} onClick={() => setPlan({ ...plan, modules: [] })}>All off</button></div>
              {Object.entries(MODULE_LABEL).map(([m, label]) => <label key={m} style={{ display: "block", fontSize: 13, padding: "3px 0" }}><input type="checkbox" checked={plan.modules.includes(m)} onChange={(e) => setPlan({ ...plan, modules: e.target.checked ? [...plan.modules, m] : plan.modules.filter((x) => x !== m) })} /> {label}</label>)}
            </fieldset>
            <p style={{ margin: 0, fontSize: 12, color: "#52625a" }}>Changing the package resets the modules to that package's defaults, which you can then adjust. Switching a module off hides it and blocks its pages; no data is deleted and it returns when switched back on. Staff roles are not changed.</p>
            <textarea style={{ ...input, minHeight: 70 }} placeholder="Reason (required, recorded in the admin activity log)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required minLength={3} />
            {error && <p style={{ margin: 0, color: "#b3412f", fontSize: 13 }}>{error}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}><button type="button" style={small} onClick={() => setPlan(null)}>Cancel</button><button style={primary} disabled={busy}>{busy ? "Please wait..." : "Save"}</button></div>
          </form>
        </div>
      )}
      {created && (
        <div role="dialog" aria-modal="true" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", display: "grid", placeItems: "center", padding: 16, zIndex: 50 }}>
          <div style={{ ...card, width: "100%", maxWidth: 520, display: "grid", gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>Invitation for {created.email}</h2>
            <p style={{ margin: 0, fontSize: 13, color: "#8a5a00" }}>Shown only once. Copy both now. It expires on {day(created.expiresAt)}.</p>
            <label style={{ fontSize: 12, color: "#6b7a70" }}>Link (send by email or message)</label>
            <div style={{ display: "flex", gap: 6 }}><input style={input} readOnly value={created.link} onFocus={(e) => e.target.select()} /><button type="button" style={small} onClick={() => copy(created.link)}>Copy</button></div>
            <label style={{ fontSize: 12, color: "#6b7a70" }}>PIN (give it separately, for example by phone)</label>
            <div style={{ display: "flex", gap: 6 }}><input style={{ ...input, fontSize: 22, letterSpacing: 4, fontWeight: 700 }} readOnly value={created.pin} /><button type="button" style={small} onClick={() => copy(created.pin)}>Copy</button></div>
            <div style={{ display: "flex", justifyContent: "flex-end" }}><button style={primary} onClick={() => setCreated(null)}>I have copied them</button></div>
          </div>
        </div>
      )}
      {revoking && (
        <div role="dialog" aria-modal="true" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", display: "grid", placeItems: "center", padding: 16, zIndex: 50 }}>
          <form onSubmit={revoke} style={{ ...card, width: "100%", maxWidth: 440, display: "grid", gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>Cancel the invitation for {revoking.email}</h2>
            <textarea style={{ ...input, minHeight: 70 }} placeholder="Reason (required, recorded in the admin activity log)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required minLength={3} autoFocus />
            {error && <p style={{ margin: 0, color: "#b3412f", fontSize: 13 }}>{error}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}><button type="button" style={small} onClick={() => setRevoking(null)}>Back</button><button style={primary} disabled={busy}>Cancel invitation</button></div>
          </form>
        </div>
      )}
      {subOf && <SubscriptionPanel token={token} businessId={subOf.id} businessName={subOf.name} onClose={() => setSubOf(null)} onChanged={() => void load(token)} />}
        </div>
      </div>
    </main>
  );
}
