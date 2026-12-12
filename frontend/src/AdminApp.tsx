import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/manrope";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Columns, Donut } from "./PlatformCharts";
import { Activity, Building2, ChevronRight, Home, LayoutGrid, LogOut, Mic, RefreshCw, Send, Sparkles, Volume2, VolumeX, X } from "lucide-react";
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
type Tab = "home" | "businesses" | "ai" | "activity" | "console";
type Chat = { who: "me" | "ai"; text: string; pending?: string; strict?: boolean };
type Reply = { speech: string; pending?: string; strict?: boolean; ai: boolean };
type Act = "approve" | "reject" | "suspend" | "reactivate" | "reset-owner";

const KEY = "platform_token";
const MODULES: Record<string, string> = { tables: "Tables & orders", rooms: "Rooms & stays", purchasing: "Suppliers & purchases", documents: "Quotations & invoices", layby: "Lay-by", loyalty: "Loyalty points", etims: "KRA eTIMS", pharmacy: "Pharmacy", assistant: "AI voice assistant", payroll: "Payroll & salary payouts", supermarket: "Supermarket pack", expenses: "Expenses", shifts: "Shifts & cash-up", branches: "Multiple branches", mpesa: "M-PESA statement", employees: "Staff & roles", credit: "Credit control", pricelevels: "Price levels", units: "Selling units", liquor: "Wines & spirits pack", hardware: "Hardware pack", beauty: "Beauty pack", memberships: "Memberships & passes" };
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


const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit", hour12: false });
type SR = { lang: string; interimResults: boolean; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null; start(): void; stop(): void };
const SpeechRec = (): (new () => SR) | null => { const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR }; return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null; };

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
  const [months, setMonths] = useState<{ label: string; value: number }[]>([]);
  const [online, setOnline] = useState<boolean | null>(null);
  // assistant
  const [chat, setChat] = useState<Chat[]>([]);
  const [say, setSay] = useState("");
  const [thinking, setThinking] = useState(false);
  const [lang, setLang] = useState<"en" | "sw">(() => { try { return localStorage.getItem("nl_lang") === "sw" ? "sw" : "en"; } catch { return "en"; } });
  const [speak, setSpeak] = useState(() => { try { return localStorage.getItem("nl_speak") !== "0"; } catch { return true; } });
  const [listening, setListening] = useState(false);
  const recRef = useRef<SR | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const canListen = typeof window !== "undefined" && SpeechRec() !== null;

  const load = useCallback(async () => {
    fetch(`${API_BASE_URL}/health/ready`, { cache: "no-store" }).then((r) => setOnline(r.ok)).catch(() => setOnline(false));
    try {
      const [o, a, me] = await Promise.all([
        apiRequest<Overview>("/platform/overview", { token: SESSION_MARKER }),
        apiRequest<Audit[]>("/platform/audit", { token: SESSION_MARKER }),
        apiRequest<{ name: string }>("/platform/me", { token: SESSION_MARKER }),
      ]);
      apiRequest<{ monthly: { m: string; total: number }[] }>("/platform/revenue", { token: SESSION_MARKER })
        .then((r) => setMonths((r.data?.monthly ?? []).slice(-6).map((x) => ({ label: new Date(`${x.m}-01T12:00:00Z`).toLocaleDateString("en-KE", { month: "short" }), value: Number(x.total) })))).catch(() => setMonths([]));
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
  useEffect(() => { if (tab === "ai") endRef.current?.scrollIntoView({ block: "end" }); }, [chat, thinking, tab]);
  useEffect(() => { try { localStorage.setItem("nl_lang", lang); localStorage.setItem("nl_speak", speak ? "1" : "0"); } catch { /* ignore */ } }, [lang, speak]);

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
    window.speechSynthesis?.cancel();
    setToken(""); setData(null); setOpen(null); setChat([]);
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
    setNote(act === "reset-owner" && r.data?.temporaryPassword ? `Temporary password for ${r.data.ownerEmail}: ${r.data.temporaryPassword} (shown once, give it to the owner)` : `${ACT_LABEL[act]}: done`);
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

  async function ask(text: string) {
    const question = text.trim(); if (!question || thinking) return;
    window.speechSynthesis?.cancel();
    setChat((c) => [...c, { who: "me", text: question }]); setSay(""); setThinking(true);
    try {
      const r = await apiRequest<Reply>("/platform/assistant/ask", { method: "POST", token: SESSION_MARKER, body: { question, lang } });
      const d = r.data;
      if (d) {
        setChat((c) => [...c.map((m) => ({ ...m, pending: undefined })), { who: "ai", text: d.speech, pending: d.pending, strict: d.strict }]);
        if (speak && "speechSynthesis" in window) { const u = new SpeechSynthesisUtterance(d.speech); u.lang = lang === "sw" ? "sw-KE" : "en-KE"; window.speechSynthesis.speak(u); }
        if (!d.pending) void load(); // an action may just have run
      }
    } catch (e) { setChat((c) => [...c, { who: "ai", text: msg(e) }]); } finally { setThinking(false); }
  }
  function listen() {
    if (listening) { recRef.current?.stop(); return; }
    const Rec = SpeechRec(); if (!Rec) return;
    const r = new Rec(); recRef.current = r;
    r.lang = lang === "sw" ? "sw-KE" : "en-KE"; r.interimResults = false;
    r.onresult = (e) => { const said = e.results[0]?.[0]?.transcript ?? ""; if (said) void ask(said); };
    r.onend = () => setListening(false); r.onerror = () => setListening(false);
    setListening(true); window.speechSynthesis?.cancel(); r.start();
  }

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data?.businesses ?? []).filter((b) => (filter === "all" || status(b) === filter) && (!s || `${b.name} ${b.ownerName ?? ""} ${b.ownerEmail ?? ""}`.toLowerCase().includes(s)));
  }, [data, q, filter]);
  const all = data?.businesses ?? [];
  const pending = all.filter((b) => status(b) === "pending");
  const suspended = all.filter((b) => status(b) === "suspended");
  const DAY = 86400000;
  const dormant = all.filter((b) => status(b) === "active" && (b.lastSaleAt ? Date.now() - new Date(b.lastSaleAt).getTime() > 14 * DAY : Date.now() - new Date(b.createdAt).getTime() > 7 * DAY));
  const top = [...all].sort((a, b) => Number(b.sales30dTotal) - Number(a.sales30dTotal)).filter((b) => Number(b.sales30dTotal) > 0).slice(0, 5);
  const topMax = Math.max(1, ...top.map((b) => Number(b.sales30dTotal)));
  const counts = { all: all.length, pending: pending.length, active: all.filter((b) => status(b) === "active").length, suspended: suspended.length };
  const sales30 = all.reduce((n, b) => n + Number(b.sales30dTotal || 0), 0);
  const nameOf = (id: string | null) => all.find((b) => b.id === id)?.name ?? "";
  const tone = (b: Biz) => (status(b) === "active" ? "ok" : status(b) === "pending" ? "warn" : "bad");
  const pctActive = all.length ? Math.round(((data?.totals.activeLast30Days ?? 0) / all.length) * 100) : 0;
  const attention = pending.length + suspended.length + dormant.length;
  const hello = new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 17 ? "Good afternoon" : "Good evening";
  const prompts = ["How is the platform doing?", "Any businesses waiting for approval?", "Revenue this month", "Open support tickets"];

  if (!token) {
    return (
      <main className="nl nl-login">
        <div className="nl-space" aria-hidden="true" />
        <form onSubmit={signIn} className="nl-card nl-signin">
          <div className="nl-orbit" aria-hidden="true"><i /><i /><img src="/admin-192.png" alt="" width={46} height={46} /></div>
          <h1>NexaLink</h1>
          <p className="nl-sub">Platform owner sign-in</p>
          <label>Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="username" autoCapitalize="none" spellCheck={false} required /></label>
          <label>Password<input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="current-password" required /></label>
          <label>Authenticator code<input className="nl-code" inputMode="numeric" maxLength={6} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.replace(/\D/g, "") })} autoComplete="one-time-code" required /></label>
          {error && <p className="nl-error" role="alert">{error}</p>}
          <button className="nl-btn nl-primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
          <small className="nl-foot">Every action is recorded in the audit log.</small>
        </form>
      </main>
    );
  }

  return (
    <div className="nl nl-shell">
      <div className="nl-space" aria-hidden="true" />
      <header className="nl-top">
        <div><small className="nl-sub">{hello}{admin ? `, ${admin}` : ""}</small><h1>NexaLink</h1></div>
        <div className="nl-top-actions">
          <span className={`nl-dot ${online === null ? "" : online ? "ok" : "bad"}`} title={online ? "System online" : "System offline"} />
          <button className="nl-icon" onClick={() => void load()} aria-label="Refresh"><RefreshCw size={17} /></button>
          <button className="nl-icon" onClick={() => void signOut()} aria-label="Sign out"><LogOut size={17} /></button>
        </div>
      </header>

      <div className={tab === "console" ? "nl-body nl-console" : tab === "ai" ? "nl-body nl-chatbody" : "nl-body"}>
        {error && <p className="nl-error nl-banner" role="alert">{error}</p>}
        {note && <p className="nl-note" role="status" onClick={() => setNote("")}>{note}</p>}

        {tab === "home" && (<>
          <section className="nl-hero">
            <div className="nl-orb" aria-label={`${pctActive}% of businesses active this month`} role="img">
              <svg viewBox="0 0 120 120">
                <circle className="o1" cx="60" cy="60" r="56" /><circle className="o2" cx="60" cy="60" r="47" />
                <circle cx="60" cy="60" r="38" fill="none" stroke="rgba(120,170,255,.16)" strokeWidth="6" />
                <circle cx="60" cy="60" r="38" fill="none" stroke="#3df5ff" strokeWidth="6" strokeLinecap="round" strokeDasharray={`${(pctActive / 100) * 238.76} 238.76`} transform="rotate(-90 60 60)" />
              </svg>
              <span><b>{pctActive}%</b><small>active</small></span>
            </div>
            <small>Sales across all businesses, last 30 days</small>
            <strong>{kes(sales30)}</strong>
            <div className="nl-hero-row"><span>{all.length} businesses</span><span>{data?.totals.users ?? 0} users</span><span>{data?.totals.activeLast30Days ?? 0} active</span></div>
          </section>
          <div className="nl-stats">
            <button className="nl-card nl-stat" onClick={() => { setFilter("pending"); setTab("businesses"); }}><small>Waiting for approval</small><strong className={pending.length ? "warn" : ""}>{pending.length}</strong></button>
            <button className="nl-card nl-stat" onClick={() => { setFilter("suspended"); setTab("businesses"); }}><small>Suspended</small><strong className={suspended.length ? "bad" : ""}>{suspended.length}</strong></button>
          </div>
          <button className="nl-ask" onClick={() => setTab("ai")}><Sparkles size={18} /><span>Ask the assistant about anything on the platform</span><ChevronRight size={16} /></button>

          <section className="nl-card"><h2>Business status</h2>
            <Donut centre={all.length} caption="businesses" slices={[{ label: "Active", value: counts.active, color: "#3df5ff" }, { label: "Waiting for approval", value: counts.pending, color: "#ffc857" }, { label: "Suspended", value: counts.suspended, color: "#ff5d8f" }]} />
          </section>
          {months.length > 0 && <section className="nl-card"><h2>Money collected, by month</h2><Columns data={months} /></section>}

          <section className="nl-card"><h2>Needs your attention</h2>
            {attention === 0 ? <p className="nl-empty">All clear. Nothing needs you right now.</p> : (<>
              {pending.map((b) => <button key={b.id} className="nl-row" onClick={() => openBiz(b)}><i className="nl-dot warn" /><span><strong>{b.name}</strong><small>Waiting for approval, registered {ago(b.createdAt)}</small></span><ChevronRight size={16} /></button>)}
              {suspended.map((b) => <button key={b.id} className="nl-row" onClick={() => openBiz(b)}><i className="nl-dot bad" /><span><strong>{b.name}</strong><small>Suspended</small></span><ChevronRight size={16} /></button>)}
              {dormant.map((b) => <button key={b.id} className="nl-row" onClick={() => openBiz(b)}><i className="nl-dot" /><span><strong>{b.name}</strong><small>{b.lastSaleAt ? `No sale since ${ago(b.lastSaleAt)}` : "No sales recorded yet"}</small></span><ChevronRight size={16} /></button>)}
            </>)}
          </section>

          {top.length > 0 && (
            <section className="nl-card"><h2>Top businesses, last 30 days</h2>
              {top.map((b) => (
                <button key={b.id} className="nl-bar" onClick={() => openBiz(b)}>
                  <span className="nl-bar-top"><strong>{b.name}</strong><b>{kes(b.sales30dTotal)}</b></span>
                  <span className="nl-track"><i style={{ width: `${Math.max(4, (Number(b.sales30dTotal) / topMax) * 100)}%` }} /></span>
                </button>))}
            </section>)}

          <section className="nl-card"><h2>Recent activity</h2>
            {audit.length === 0 ? <p className="nl-empty">No activity yet.</p> : audit.slice(0, 5).map((a) => (
              <p key={a.id} className="nl-line"><time>{hhmm(a.createdAt)}</time> {a.action.replace(/[._]/g, " ")} <small>{nameOf(a.businessId) || "platform"}</small></p>))}
          </section>
        </>)}

        {tab === "businesses" && (<>
          <input className="nl-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, owner or email" aria-label="Search" autoCapitalize="none" spellCheck={false} />
          <div className="nl-seg" role="tablist">
            {(["all", "pending", "active", "suspended"] as const).map((f) => <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>{f === "pending" ? "Waiting" : f[0]!.toUpperCase() + f.slice(1)}<b>{counts[f]}</b></button>)}
          </div>
          <section className="nl-card nl-flush">
            {list.length === 0 ? <p className="nl-empty">No business matches.</p> : list.map((b) => (
              <button key={b.id} className="nl-row" onClick={() => openBiz(b)}>
                <i className={`nl-dot ${tone(b)}`} />
                <span><strong>{b.name}</strong><small>{b.ownerName ?? "No owner"} · {b.businessType === b.package ? b.package : `${b.businessType}/${b.package}`}</small></span>
                <span className="nl-side"><b>{kes(b.sales30dTotal)}</b><small>{ago(b.lastSaleAt)}</small></span>
              </button>))}
          </section>
        </>)}

        {tab === "ai" && (<>
          <div className="nl-chat-head">
            <div><h2>Assistant</h2><small>Ask for any report, or tell it what to do. It asks you to confirm before it changes anything.</small></div>
            <div className="nl-chat-tools">
              <button className="nl-pill" onClick={() => setLang(lang === "en" ? "sw" : "en")} aria-label="Language">{lang === "en" ? "English" : "Kiswahili"}</button>
              <button className="nl-icon" onClick={() => { setSpeak(!speak); window.speechSynthesis?.cancel(); }} aria-label={speak ? "Mute replies" : "Speak replies"}>{speak ? <Volume2 size={17} /> : <VolumeX size={17} />}</button>
            </div>
          </div>
          <div className="nl-msgs">
            {chat.length === 0 && (
              <div className="nl-start"><Sparkles size={26} /><p>What would you like to know?</p>
                <div className="nl-chips">{prompts.map((p) => <button key={p} onClick={() => void ask(p)}>{p}</button>)}</div></div>)}
            {chat.map((m, i) => (
              <div key={i} className={`nl-msg ${m.who}`}>
                <p>{m.text}</p>
                {m.pending && i === chat.length - 1 && !thinking && (
                  <div className="nl-confirm">
                    <button className="nl-btn nl-primary" onClick={() => void ask(m.strict ? "confirm" : "yes")}>{m.strict ? "Confirm" : "Yes, do it"}</button>
                    <button className="nl-btn" onClick={() => void ask("no")}>Cancel</button>
                  </div>)}
              </div>))}
            {thinking && <div className="nl-msg ai"><p className="nl-typing"><i /><i /><i /></p></div>}
            <div ref={endRef} />
          </div>
          <form className="nl-compose" onSubmit={(e) => { e.preventDefault(); void ask(say); }}>
            {canListen && <button type="button" className={listening ? "nl-mic on" : "nl-mic"} onClick={listen} aria-label={listening ? "Stop listening" : "Speak"}><Mic size={20} /></button>}
            <input value={say} onChange={(e) => setSay(e.target.value)} placeholder={listening ? "Listening…" : "Type a question or command"} aria-label="Message" enterKeyHint="send" />
            <button className="nl-send" disabled={!say.trim() || thinking} aria-label="Send"><Send size={18} /></button>
          </form>
        </>)}

        {tab === "activity" && (
          <section className="nl-card nl-flush"><h2 className="nl-pad">Audit trail</h2>
            {audit.length === 0 ? <p className="nl-empty">No activity yet.</p> : audit.map((a) => (
              <div key={a.id} className="nl-log"><time>{new Date(a.createdAt).toLocaleString("en-KE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}</time><span><strong>{a.action.replace(/[._]/g, " ")}</strong><small>{nameOf(a.businessId) || "Platform"} · {a.adminName}</small>{a.reason && <em>{a.reason}</em>}</span></div>))}
          </section>)}

        {tab === "console" && <div className="nl-paper"><PlatformAdmin /></div>}
      </div>

      <nav className="nl-nav" aria-label="Sections">
        {([["home", "Home", Home], ["businesses", "Businesses", Building2], ["ai", "Assistant", Sparkles], ["activity", "Audit", Activity], ["console", "Console", LayoutGrid]] as const).map(([id, label, Icon]) => (
          <button key={id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}><Icon size={21} strokeWidth={1.8} /><span>{label}</span></button>))}
      </nav>

      {open && (
        <div className="nl-sheet-wrap" onClick={() => setOpen(null)}>
          <div className="nl-sheet" role="dialog" aria-label={open.name} onClick={(e) => e.stopPropagation()}>
            <div className="nl-sheet-head"><div><h2>{open.name}</h2><small>{open.ownerName ?? "No owner"}{open.ownerEmail ? ` · ${open.ownerEmail}` : ""}</small></div><button className="nl-icon" onClick={() => setOpen(null)} aria-label="Close"><X size={18} /></button></div>
            <dl className="nl-kv">
              <div><dt>Status</dt><dd><i className={`nl-dot ${tone(open)}`} /> {STATUS_LABEL[status(open)]}</dd></div>
              <div><dt>Package</dt><dd>{open.package}</dd></div>
              <div><dt>Sales, 30 days</dt><dd>{kes(open.sales30dTotal)} <small>({open.sales30dCount})</small></dd></div>
              <div><dt>Sales, all time</dt><dd>{kes(open.salesTotal)} <small>({open.salesCount})</small></dd></div>
              <div><dt>Last sale</dt><dd>{ago(open.lastSaleAt)}</dd></div>
              <div><dt>Users / products</dt><dd>{open.users} / {open.products}</dd></div>
              <div><dt>Registered</dt><dd>{ago(open.createdAt)}</dd></div>
            </dl>
            {error && <p className="nl-error" role="alert">{error}</p>}

            {act ? (
              <form onSubmit={runAct} className="nl-form">
                <h3>{ACT_LABEL[act]}</h3>
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (saved in the audit log)" required rows={3} />
                <div className="nl-two"><button type="button" className="nl-btn" onClick={() => setAct(null)}>Back</button><button className={`nl-btn ${act === "reject" || act === "suspend" ? "nl-danger" : "nl-primary"}`} disabled={busy}>{busy ? "Working…" : `Confirm ${ACT_LABEL[act].toLowerCase()}`}</button></div>
              </form>
            ) : (<>
              <div className="nl-actions">
                {open.approvalStatus === "pending" && <><button className="nl-btn nl-primary" onClick={() => setAct("approve")}>Approve</button><button className="nl-btn nl-danger" onClick={() => setAct("reject")}>Reject</button></>}
                {open.approvalStatus === "approved" && (open.isActive ? <button className="nl-btn nl-danger" onClick={() => setAct("suspend")}>Suspend</button> : <button className="nl-btn nl-primary" onClick={() => setAct("reactivate")}>Reactivate</button>)}
                {open.approvalStatus === "approved" && <button className="nl-btn" onClick={() => setAct("reset-owner")}>Reset owner password</button>}
              </div>
              <form onSubmit={saveModules} className="nl-form">
                <h3>Features</h3>
                <div className="nl-mods">
                  {Object.entries(MODULES).map(([k, label]) => (
                    <label key={k}><span>{label}</span><input type="checkbox" checked={mods.includes(k)} onChange={(e) => setMods(e.target.checked ? [...mods, k] : mods.filter((m) => m !== k))} /></label>))}
                </div>
                {Object.keys(MODULES).filter((m) => mods.includes(m)).join() !== Object.keys(MODULES).filter((m) => open.modules.includes(m)).join() && (<>
                  <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for the change" required />
                  <button className="nl-btn nl-primary" disabled={busy}>{busy ? "Saving…" : "Save features"}</button>
                </>)}
              </form>
            </>)}
          </div>
        </div>)}
    </div>
  );
}
