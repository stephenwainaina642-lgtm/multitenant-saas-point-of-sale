import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, Building2, ChevronRight, Home, LayoutGrid, LogOut, RefreshCw, Terminal, X } from "lucide-react";
import PlatformAdmin from "./PlatformAdmin";
import { API_BASE_URL, apiRequest, SESSION_MARKER } from "./api/client";
import { money } from "./money";

/**
 * NexaLink: the platform owner's own phone app (installable from /admin.html).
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
type Tab = "home" | "businesses" | "activity" | "shell" | "console";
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


const BOOT = ["nexalink control plane v1.0", "[ ok ] tls session established", "[ ok ] session guard armed", "[ ok ] audit log online", "authentication required_"];
const bar = (ratio: number, n = 14) => "█".repeat(Math.max(0, Math.round(ratio * n))) + "░".repeat(Math.max(0, n - Math.round(ratio * n)));
const pad = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + "…" : t.padEnd(n));
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit", hour12: false });

function MatrixRain() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = c.getContext("2d"); if (!ctx) return;
    const size = 15; let cols = 0; let drops: number[] = [];
    const fit = () => { c.width = innerWidth; c.height = innerHeight; cols = Math.ceil(c.width / size); drops = Array.from({ length: cols }, () => Math.random() * -40); };
    fit(); addEventListener("resize", fit);
    const chars = "01アイウエオカキクケコサシスセソタチツテト{}[]<>/\\$#%";
    const t = setInterval(() => {
      ctx.fillStyle = "rgba(2,5,3,.12)"; ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#39ff7a"; ctx.font = `${size}px monospace`;
      drops.forEach((y, i) => { ctx.fillText(chars[Math.floor(Math.random() * chars.length)]!, i * size, y * size); drops[i] = y * size > c.height && Math.random() > 0.975 ? 0 : y + 1; });
    }, 70);
    return () => { clearInterval(t); removeEventListener("resize", fit); };
  }, []);
  return <canvas ref={ref} className="pa-rain" aria-hidden="true" />;
}

export default function AdminApp() {
  const [token, setToken] = useState(() => { try { return sessionStorage.getItem(KEY) || ""; } catch { return ""; } });
  const [form, setForm] = useState({ email: "", password: "", code: "" });
  const [boot, setBoot] = useState(0);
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
  const [out, setOut] = useState<{ t: string; c?: string }[]>([{ t: "nexalink shell. type help", c: "dim" }]);
  const [cmd, setCmd] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (token) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { setBoot(BOOT.length); return; }
    const t = setInterval(() => setBoot((n) => (n >= BOOT.length ? n : n + 1)), 260);
    return () => clearInterval(t);
  }, [token]);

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
  useEffect(() => {
    const on = () => { if (token && document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [token, load]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [out, tab]);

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
    setToken(""); setData(null); setOpen(null); setBoot(0);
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
    setNote(act === "reset-owner" && r.data?.temporaryPassword ? `temp password for ${r.data.ownerEmail}: ${r.data.temporaryPassword}  (shown once, give it to the owner)` : `${act}: ok`);
    setAct(null); setReason(""); setOpen(null); await load();
  }
  async function saveModules(ev: React.FormEvent) {
    ev.preventDefault(); if (!open) return;
    const wanted = Object.keys(MODULES).filter((m) => mods.includes(m));
    const r = await post(`/platform/businesses/${open.id}/modules`, { modules: wanted, reason });
    if (!r) return;
    setNote(`features updated: ${open.name}`); setReason(""); setOpen(null); await load();
  }
  const openBiz = (b: Biz) => { setOpen(b); setAct(null); setReason(""); setMods(b.modules); setError(""); };

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data?.businesses ?? []).filter((b) => (filter === "all" || status(b) === filter) && (!s || `${b.name} ${b.ownerName ?? ""} ${b.ownerEmail ?? ""}`.toLowerCase().includes(s)));
  }, [data, q, filter]);
  const all = data?.businesses ?? [];
  const pending = all.filter((b) => status(b) === "pending");
  const suspended = all.filter((b) => status(b) === "suspended");
  const DAY = 86400000;
  const dormant = all.filter((b) => status(b) === "active" && (b.lastSaleAt ? Date.now() - new Date(b.lastSaleAt).getTime() > 14 * DAY : Date.now() - new Date(b.createdAt).getTime() > 7 * DAY));
  const top = [...all].sort((a, b) => Number(b.sales30dTotal) - Number(a.sales30dTotal)).filter((b) => Number(b.sales30dTotal) > 0).slice(0, 6);
  const topMax = Math.max(1, ...top.map((b) => Number(b.sales30dTotal)));
  const counts = { all: all.length, pending: pending.length, active: all.filter((b) => status(b) === "active").length, suspended: suspended.length };
  const sales30 = all.reduce((n, b) => n + Number(b.sales30dTotal || 0), 0);
  const nameOf = (id: string | null) => all.find((b) => b.id === id)?.name ?? "";
  const led = (b: Biz) => (status(b) === "active" ? "ok" : status(b) === "pending" ? "warn" : "bad");

  function run(line: string) {
    const [c = "", ...args] = line.trim().split(/\s+/); const arg = args.join(" ").toLowerCase();
    const add = (...l: { t: string; c?: string }[]) => setOut((o) => [...o, { t: `$ ${line.trim()}`, c: "cmd" }, ...l].slice(-200));
    if (!c) return;
    switch (c.toLowerCase()) {
      case "help": return add({ t: "status          health and totals" }, { t: "ls [filter]     tenants: all|pending|active|suspended" }, { t: "top             sales_30d ranking" }, { t: "audit [n]       last n audit events" }, { t: "open <name>     inspect a tenant (actions inside)" }, { t: "whoami          current operator" }, { t: "clear           clear screen" }, { t: "logout          end session" });
      case "status": return add({ t: `api    ${probe ? `${probe.ms}ms` : "?"}  db ${probe ? (probe.db ? "ok" : "DOWN") : "?"}`, c: probe?.db ? "ok" : "bad" }, { t: `tenants ${all.length}  active ${counts.active}  waiting ${counts.pending}  suspended ${counts.suspended}` }, { t: `sales_30d ${kes(sales30)}` });
      case "ls": {
        const f = arg ? (["pending", "active", "suspended"].find((x) => x.startsWith(arg)) ?? "all") : "all";
        const rows = all.filter((b) => f === "all" || status(b) === f);
        return add(...(rows.length ? rows.map((b) => ({ t: `${pad(b.name, 20)} ${pad(status(b), 9)} ${kes(b.sales30dTotal)}`, c: led(b) })) : [{ t: "no rows", c: "dim" }]));
      }
      case "top": return add(...(top.length ? top.map((b) => ({ t: `${pad(b.name, 14)} ${bar(Number(b.sales30dTotal) / topMax, 12)} ${kes(b.sales30dTotal)}` })) : [{ t: "no sales in the last 30 days", c: "dim" }]));
      case "audit": { const n = Math.min(30, Math.max(1, Number(args[0]) || 8)); return add(...(audit.length ? audit.slice(0, n).map((a) => ({ t: `${hhmm(a.createdAt)} ${a.action.replace(/[._]/g, " ")} ${nameOf(a.businessId)} (${a.adminName})` })) : [{ t: "no events", c: "dim" }])); }
      case "open": {
        const m = all.filter((b) => b.name.toLowerCase().includes(arg));
        if (!arg) return add({ t: "usage: open <name>", c: "warn" });
        if (m.length === 1) { add({ t: `opening ${m[0]!.name}`, c: "ok" }); return openBiz(m[0]!); }
        return add(...(m.length ? [{ t: "be more specific:", c: "warn" }, ...m.map((b) => ({ t: `  ${b.name}` }))] : [{ t: "no tenant matches", c: "bad" }]));
      }
      case "whoami": return add({ t: admin ? `${admin.toLowerCase()}@nexalink` : "unknown" });
      case "clear": return setOut([]);
      case "logout": void signOut(); return;
      default: return add({ t: `${c}: command not found. try help`, c: "bad" });
    }
  }

  if (!token) {
    return (
      <main className="pa pa-login">
        <MatrixRain />
        <div className="pa-term">
          <pre className="pa-boot">{BOOT.slice(0, boot).map((l, i) => <span key={i} className={l.startsWith("[ ok ]") ? "ok" : ""}>{l}{"\n"}</span>)}</pre>
          {boot >= BOOT.length && (
            <form onSubmit={signIn} className="pa-form">
              <label><span>login:</span><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="username" autoCapitalize="none" spellCheck={false} required /></label>
              <label><span>password:</span><input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="current-password" required /></label>
              <label><span>totp:</span><input className="pa-code" inputMode="numeric" maxLength={6} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.replace(/\D/g, "") })} autoComplete="one-time-code" required /></label>
              {error && <p className="pa-error" role="alert">! {error}</p>}
              <button className="pa-btn pa-btn-primary" disabled={busy}>{busy ? "authenticating…" : "[ authenticate ]"}</button>
              <p className="pa-foot">restricted system. all actions are logged.</p>
            </form>)}
        </div>
      </main>
    );
  }

  return (
    <div className="pa pa-shell">
      <header className="pa-top">
        <div className="pa-brand"><span>{admin ? admin.toLowerCase() : "root"}@nexalink</span><span className="pa-path">:~$</span><i className="pa-cursor" /></div>
        <div className="pa-top-actions">
          <button className="pa-icon" onClick={() => void load()} aria-label="Refresh"><RefreshCw size={16} /></button>
          <button className="pa-icon" onClick={() => void signOut()} aria-label="Sign out"><LogOut size={16} /></button>
        </div>
      </header>
      <div className="pa-status" role="status">
        <span className={`pa-led ${!probe ? "wait" : probe.db ? (probe.ms > 2500 ? "warn" : "ok") : "bad"}`} />
        <span>{!probe ? "probing" : probe.db ? (probe.ms > 2500 ? "slow" : "nominal") : "DB DOWN"}</span>
        <span className="pa-sep">|</span><span>api {probe ? `${probe.ms}ms` : "-"}</span>
        <span className="pa-sep">|</span><span>db {probe ? (probe.db ? "ok" : "down") : "-"}</span>
        <span className="pa-fill" /><span>{(probe?.at ?? new Date()).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit", hour12: false })}</span>
      </div>

      <div className={tab === "console" ? "pa-body pa-console" : "pa-body"}>
        {error && <p className="pa-error pa-banner" role="alert">! {error}</p>}
        {note && <p className="pa-note" role="status" onClick={() => setNote("")}>{note}</p>}

        {tab === "home" && (<>
          <fieldset className="pa-box"><legend>sales_30d</legend><strong className="pa-big">{kes(sales30)}</strong><small>all tenants, last 30 days</small></fieldset>
          <div className="pa-grid">
            <button className="pa-box pa-cell" onClick={() => { setFilter("all"); setTab("businesses"); }}><legend>tenants</legend><strong>{all.length}</strong></button>
            <button className="pa-box pa-cell" onClick={() => { setFilter("active"); setTab("businesses"); }}><legend>active_30d</legend><strong>{data?.totals.activeLast30Days ?? 0}<small>/{all.length}</small></strong></button>
            <div className="pa-box pa-cell"><span className="pa-k">users</span><strong>{data?.totals.users ?? 0}</strong></div>
            <button className="pa-box pa-cell" onClick={() => { setFilter("pending"); setTab("businesses"); }}><legend>waiting</legend><strong className={pending.length ? "warn" : ""}>{pending.length}</strong></button>
          </div>

          <fieldset className="pa-box"><legend>attention [{pending.length + suspended.length + dormant.length}]</legend>
            {pending.length + suspended.length + dormant.length === 0 ? <p className="pa-empty">queue empty. nothing needs you.</p> : (<>
              {pending.map((b) => <button key={b.id} className="pa-q" onClick={() => openBiz(b)}><span className="pa-led warn" /><span><strong>{b.name}</strong><small>approval pending, registered {ago(b.createdAt)}</small></span><ChevronRight size={15} /></button>)}
              {suspended.map((b) => <button key={b.id} className="pa-q" onClick={() => openBiz(b)}><span className="pa-led bad" /><span><strong>{b.name}</strong><small>suspended</small></span><ChevronRight size={15} /></button>)}
              {dormant.map((b) => <button key={b.id} className="pa-q" onClick={() => openBiz(b)}><span className="pa-led idle" /><span><strong>{b.name}</strong><small>{b.lastSaleAt ? `no sale since ${ago(b.lastSaleAt)}` : "no sales recorded"}</small></span><ChevronRight size={15} /></button>)}
            </>)}
          </fieldset>

          {top.length > 0 && (
            <fieldset className="pa-box"><legend>top by sales_30d</legend>
              {top.map((b) => (
                <button key={b.id} className="pa-ascii" onClick={() => openBiz(b)}>
                  <span>{pad(b.name, 13)}</span><span className="pa-blocks">{bar(Number(b.sales30dTotal) / topMax, 10)}</span><span className="pa-val">{kes(b.sales30dTotal)}</span>
                </button>))}
            </fieldset>)}

          <fieldset className="pa-box"><legend>tail -f audit</legend>
            {audit.length === 0 ? <p className="pa-empty">no events yet.</p> : audit.slice(0, 6).map((a) => (
              <p key={a.id} className="pa-line"><time>{hhmm(a.createdAt)}</time> {a.action.replace(/[._]/g, " ")} <small>{nameOf(a.businessId) || "platform"}</small></p>))}
          </fieldset>
        </>)}

        {tab === "businesses" && (<>
          <label className="pa-prompt"><span>grep&gt;</span><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="name, owner, email" aria-label="Search" autoCapitalize="none" spellCheck={false} /></label>
          <div className="pa-seg" role="tablist">
            {(["all", "pending", "active", "suspended"] as const).map((f) => <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>{f === "pending" ? "waiting" : f}<b>{counts[f]}</b></button>)}
          </div>
          <fieldset className="pa-box pa-flush"><legend>ls tenants [{list.length}]</legend>
            {list.length === 0 ? <p className="pa-empty">no match.</p> : list.map((b) => (
              <button key={b.id} className="pa-biz" onClick={() => openBiz(b)}>
                <span className={`pa-led ${led(b)}`} />
                <span className="pa-biz-main"><strong>{b.name}</strong><small>{b.ownerName ?? "no owner"} · {b.businessType === b.package ? b.package : `${b.businessType}/${b.package}`}</small></span>
                <span className="pa-biz-side"><b>{kes(b.sales30dTotal)}</b><small>{ago(b.lastSaleAt)}</small></span>
              </button>))}
          </fieldset>
        </>)}

        {tab === "activity" && (
          <fieldset className="pa-box pa-flush"><legend>tail audit [{audit.length}]</legend>
            {audit.length === 0 ? <p className="pa-empty">no events yet.</p> : audit.map((a) => (
              <div key={a.id} className="pa-log"><time>{new Date(a.createdAt).toLocaleString("en-KE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}</time><span><strong>{a.action.replace(/[._]/g, " ")}</strong><small>{nameOf(a.businessId) || "platform"} · {a.adminName}</small>{a.reason && <em>&gt; {a.reason}</em>}</span></div>))}
          </fieldset>)}

        {tab === "shell" && (
          <div className="pa-shellbox">
            <div className="pa-out">
              {out.map((l, i) => <p key={i} className={l.c ?? ""}>{l.t}</p>)}
              <div ref={endRef} />
            </div>
            <div className="pa-chips">{["help", "status", "ls", "top", "audit"].map((c) => <button key={c} onClick={() => run(c)}>{c}</button>)}</div>
            <form className="pa-prompt" onSubmit={(e) => { e.preventDefault(); run(cmd); setCmd(""); }}>
              <span>$</span><input value={cmd} onChange={(e) => setCmd(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="type a command" aria-label="Command" enterKeyHint="send" />
            </form>
          </div>)}

        {tab === "console" && <div className="pa-paper"><PlatformAdmin /></div>}
      </div>

      <nav className="pa-nav" aria-label="Sections">
        {([["home", "home", Home], ["businesses", "tenants", Building2], ["activity", "audit", Activity], ["shell", "shell", Terminal], ["console", "web", LayoutGrid]] as const).map(([id, label, Icon]) => (
          <button key={id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}><Icon size={20} strokeWidth={1.6} /><span>{label}</span></button>))}
      </nav>

      {open && (
        <div className="pa-sheet-wrap" onClick={() => setOpen(null)}>
          <div className="pa-sheet" role="dialog" aria-label={open.name} onClick={(e) => e.stopPropagation()}>
            <div className="pa-sheet-head"><div><h2>&gt; {open.name}</h2><small>{open.ownerName ?? "no owner"}{open.ownerEmail ? ` · ${open.ownerEmail}` : ""}</small></div><button className="pa-icon" onClick={() => setOpen(null)} aria-label="Close"><X size={17} /></button></div>
            <dl className="pa-kv">
              <div><dt>state</dt><dd><span className={`pa-led ${led(open)}`} /> {STATUS_LABEL[status(open)].toLowerCase()}</dd></div>
              <div><dt>package</dt><dd>{open.package}</dd></div>
              <div><dt>sales_30d</dt><dd>{kes(open.sales30dTotal)} <small>({open.sales30dCount})</small></dd></div>
              <div><dt>sales_all</dt><dd>{kes(open.salesTotal)} <small>({open.salesCount})</small></dd></div>
              <div><dt>last_sale</dt><dd>{ago(open.lastSaleAt)}</dd></div>
              <div><dt>users/products</dt><dd>{open.users}/{open.products}</dd></div>
              <div><dt>registered</dt><dd>{ago(open.createdAt)}</dd></div>
            </dl>
            {error && <p className="pa-error" role="alert">! {error}</p>}

            {act ? (
              <form onSubmit={runAct} className="pa-form">
                <h3># {ACT_LABEL[act].toLowerCase()}</h3>
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="reason (written to the audit log)" required rows={3} />
                <div className="pa-two"><button type="button" className="pa-btn" onClick={() => setAct(null)}>[ back ]</button><button className={`pa-btn ${act === "reject" || act === "suspend" ? "pa-btn-danger" : "pa-btn-primary"}`} disabled={busy}>{busy ? "working…" : `[ confirm ${ACT_LABEL[act].toLowerCase()} ]`}</button></div>
              </form>
            ) : (<>
              <div className="pa-actions">
                {open.approvalStatus === "pending" && <><button className="pa-btn pa-btn-primary" onClick={() => setAct("approve")}>[ approve ]</button><button className="pa-btn pa-btn-danger" onClick={() => setAct("reject")}>[ reject ]</button></>}
                {open.approvalStatus === "approved" && (open.isActive ? <button className="pa-btn pa-btn-danger" onClick={() => setAct("suspend")}>[ suspend ]</button> : <button className="pa-btn pa-btn-primary" onClick={() => setAct("reactivate")}>[ reactivate ]</button>)}
                {open.approvalStatus === "approved" && <button className="pa-btn" onClick={() => setAct("reset-owner")}>[ reset owner password ]</button>}
              </div>
              <form onSubmit={saveModules} className="pa-form">
                <h3># features</h3>
                <div className="pa-mods">
                  {Object.entries(MODULES).map(([k, label]) => (
                    <label key={k} className={mods.includes(k) ? "on" : ""}><input type="checkbox" checked={mods.includes(k)} onChange={(e) => setMods(e.target.checked ? [...mods, k] : mods.filter((m) => m !== k))} /><span>{label}</span></label>))}
                </div>
                {Object.keys(MODULES).filter((m) => mods.includes(m)).join() !== Object.keys(MODULES).filter((m) => open.modules.includes(m)).join() && (<>
                  <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="reason for the change" required />
                  <button className="pa-btn pa-btn-primary" disabled={busy}>{busy ? "saving…" : "[ save features ]"}</button>
                </>)}
              </form>
            </>)}
          </div>
        </div>)}
    </div>
  );
}
