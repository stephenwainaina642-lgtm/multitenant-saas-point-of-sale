import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { amount } from "./money";
import { useNotify } from "./useNotify";

type Employee = { id: string; name: string; phone: string | null; monthlySalary: number; applyStatutory: boolean; kraPin: string | null; isActive: boolean; notes: string | null };
type RunRow = { id: string; period: string; status: string; employees: number; total: number; paid: number };
type Item = { id: string; name: string; phone: string | null; gross: number; allowances: number; nssf: number; shif: number; housingLevy: number; paye: number; advances: number; otherDeductions: number; net: number; note: string | null; payStatus: string; payMethod: string | null; receipt: string | null; failureReason: string | null; paidAt: string | null };
type Run = { id: string; period: string; status: string; business: string; items: Item[] };
type Settings = { environment: string; shortcode: string | null; initiator: string | null; enabled: boolean; hasPin: boolean; hasConsumerKey: boolean; hasConsumerSecret: boolean; hasSecurityCredential: boolean; dailyLimit: number; perPaymentLimit: number; resultUrl: string | null; timeoutUrl: string | null; paidToday: number };
type PayReport = { sent: number; skipped: { name: string; reason: string }[]; failed: { name: string; reason: string }[] };
type Tab = "runs" | "employees" | "settings";

const STATUS: Record<string, string> = { pending: "Not paid", processing: "Sending…", paid: "Paid", failed: "Failed", unknown: "Check M-PESA" };
const COLOR: Record<string, string> = { paid: "#067647", failed: "#b42318", unknown: "#b54708", processing: "#175cd3", pending: "#6b7a70" };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const thisMonth = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 7);

function printPayslips(run: Run, items: Item[]) {
  const w = window.open("", "_blank");
  if (!w) return;
  const k = (n: number) => `KSh ${amount(n)}`;
  const slip = (i: Item) => `<section><h2>${esc(run.business)}</h2><h3>Payslip, ${esc(run.period)}</h3><p><b>${esc(i.name)}</b></p>
    <table><tr><td>Basic salary</td><td>${k(i.gross)}</td></tr>${i.allowances ? `<tr><td>Allowances</td><td>${k(i.allowances)}</td></tr>` : ""}
    ${i.nssf ? `<tr><td>NSSF</td><td>- ${k(i.nssf)}</td></tr><tr><td>SHIF</td><td>- ${k(i.shif)}</td></tr><tr><td>Affordable housing levy</td><td>- ${k(i.housingLevy)}</td></tr><tr><td>PAYE</td><td>- ${k(i.paye)}</td></tr>` : ""}
    ${i.advances ? `<tr><td>Advances recovered</td><td>- ${k(i.advances)}</td></tr>` : ""}${i.otherDeductions ? `<tr><td>Other deductions</td><td>- ${k(i.otherDeductions)}</td></tr>` : ""}
    <tr class="net"><td>Net pay</td><td>${k(i.net)}</td></tr></table>${i.note ? `<p>${esc(i.note)}</p>` : ""}${i.receipt ? `<p>M-PESA reference ${esc(i.receipt)}</p>` : ""}</section>`;
  w.document.write(`<!doctype html><title>Payslips ${esc(run.period)}</title><style>body{font:14px system-ui;margin:24px}section{max-width:420px;margin:0 auto 32px;page-break-after:always}h2,h3{margin:0 0 4px}table{width:100%;border-collapse:collapse}td{padding:5px 0;border-bottom:1px solid #ddd}td+td{text-align:right}.net td{font-weight:700;border-top:2px solid #000}</style>${items.map(slip).join("")}`);
  w.document.close();
  w.focus();
  w.print();
}

export default function PayrollWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const req = useCallback(<T,>(path: string, o: { method?: "GET" | "POST" | "PUT"; body?: unknown } = {}) => apiRequest<T>(`/payroll${path}`, { token, businessId, ...o }), [token, businessId]);
  const [tab, setTab] = useState<Tab>("runs");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const [busy, setBusy] = useState(false);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [run, setRun] = useState<Run | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [pin, setPin] = useState("");
  const [period, setPeriod] = useState(thisMonth());
  const [report, setReport] = useState<PayReport | null>(null);
  const [emp, setEmp] = useState<{ id?: string; name: string; phone: string; monthlySalary: string; applyStatutory: boolean; kraPin: string }>({ name: "", phone: "", monthlySalary: "", applyStatutory: true, kraPin: "" });
  const [set, setSet] = useState({ environment: "sandbox", shortcode: "", initiator: "", consumerKey: "", consumerSecret: "", securityCredential: "", dailyLimit: "", perPaymentLimit: "", newPin: "", currentPin: "" });

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true); setError(""); setMessage("");
    try { await fn(); if (ok) setMessage(ok); } catch (e) { setError(e instanceof Error ? e.message : "Something went wrong."); } finally { setBusy(false); }
  };
  const loadEmployees = useCallback(async () => setEmployees((await req<Employee[]>("/employees")).data ?? []), [req]);
  const loadRuns = useCallback(async () => setRuns((await req<RunRow[]>("/runs")).data ?? []), [req]);
  const loadSettings = useCallback(async () => {
    const s = (await req<Settings>("/settings")).data!;
    setSettings(s);
    setSet((x) => ({ ...x, environment: s.environment, shortcode: s.shortcode ?? "", initiator: s.initiator ?? "", dailyLimit: String(s.dailyLimit), perPaymentLimit: String(s.perPaymentLimit) }));
  }, [req]);
  const openRun = useCallback(async (id: string) => setRun((await req<Run>(`/runs/${id}`)).data ?? null), [req]);
  useEffect(() => { void act(async () => { await Promise.all([loadEmployees(), loadRuns(), loadSettings()]); }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const refreshRun = async () => { if (run) await openRun(run.id); await loadRuns(); };
  const pinBody = () => ({ pin });
  const needPin = () => { if (!/^\d{6}$/.test(pin)) throw new Error("Enter your 6-digit payout PIN."); };
  const unpaid = run?.items.filter((i) => i.payStatus === "pending" || i.payStatus === "failed") ?? [];
  const total = run?.items.reduce((n, i) => n + i.net, 0) ?? 0;

  const editItem = (i: Item, patch: Partial<Pick<Item, "allowances" | "advances" | "otherDeductions">>) =>
    act(async () => { await req(`/runs/${run!.id}/items/${i.id}`, { method: "PUT", body: patch }); await refreshRun(); });

  return (
    <section style={{ display: "grid", gap: 16 }}>
      <article className="panel" style={{ padding: 24 }}>
        <div className="panel-heading"><div><h2>Payroll</h2><p>Monthly salaries with Kenyan statutory deductions, payslips, and optional M-PESA salary payouts released only with your payout PIN.</p></div></div>
        <div style={{ display: "flex", gap: 8, margin: "12px 0", flexWrap: "wrap" }}>
          {([["runs", "Payroll runs"], ["employees", "Employees"], ["settings", "Payout settings"]] as [Tab, string][]).map(([id, label]) => <button key={id} type="button" className={tab === id ? "button-primary" : "button-secondary"} onClick={() => setTab(id)}>{label}</button>)}
        </div>

        {tab === "employees" && (<>
          <form onSubmit={(e) => { e.preventDefault(); void act(async () => { const body = { ...emp, monthlySalary: Number(emp.monthlySalary) }; if (emp.id) await req(`/employees/${emp.id}`, { method: "PUT", body }); else await req("/employees", { method: "POST", body }); setEmp({ name: "", phone: "", monthlySalary: "", applyStatutory: true, kraPin: "" }); await loadEmployees(); }, "Employee saved"); }} style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", alignItems: "end", marginBottom: 12 }}>
            <input value={emp.name} onChange={(e) => setEmp({ ...emp, name: e.target.value })} placeholder="Name" required maxLength={120} aria-label="Name" />
            <input value={emp.phone} onChange={(e) => setEmp({ ...emp, phone: e.target.value })} placeholder="M-PESA phone, 0712…" inputMode="tel" aria-label="Phone" />
            <input type="number" min="0" step="any" inputMode="decimal" value={emp.monthlySalary} onChange={(e) => setEmp({ ...emp, monthlySalary: e.target.value })} placeholder="Monthly salary (KSh)" required aria-label="Monthly salary" />
            <input value={emp.kraPin} onChange={(e) => setEmp({ ...emp, kraPin: e.target.value })} placeholder="KRA PIN (optional)" maxLength={20} aria-label="KRA PIN" />
            <label style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={emp.applyStatutory} onChange={(e) => setEmp({ ...emp, applyStatutory: e.target.checked })} /> Deduct NSSF, SHIF, housing levy and PAYE</label>
            <div style={{ display: "flex", gap: 6 }}><button type="submit" className="button-primary" disabled={busy}>{emp.id ? "Save changes" : "Add employee"}</button>{emp.id && <button type="button" className="button-secondary" onClick={() => setEmp({ name: "", phone: "", monthlySalary: "", applyStatutory: true, kraPin: "" })}>Cancel</button>}</div>
          </form>
          <div className="table-scroll"><table>
            <thead><tr><th>Name</th><th>Phone</th><th>Monthly salary</th><th>Deductions</th><th></th></tr></thead>
            <tbody>{employees.length === 0 ? <tr><td colSpan={5} className="empty-row">No employees yet. Add the people you pay each month.</td></tr> : employees.map((x) => (
              <tr key={x.id} style={{ opacity: x.isActive ? 1 : 0.5 }}>
                <td>{x.name}{!x.isActive && <div className="customer-secondary-text">Not on payroll</div>}</td><td>{x.phone ?? "—"}</td><td>KSh {amount(x.monthlySalary)}</td><td>{x.applyStatutory ? "Statutory" : "None"}</td>
                <td><div style={{ display: "flex", gap: 6 }}>
                  <button type="button" className="button-secondary" onClick={() => setEmp({ id: x.id, name: x.name, phone: x.phone ?? "", monthlySalary: String(x.monthlySalary), applyStatutory: x.applyStatutory, kraPin: x.kraPin ?? "" })}>Edit</button>
                  <button type="button" className="button-secondary" onClick={() => void act(async () => { await req(`/employees/${x.id}`, { method: "PUT", body: { isActive: !x.isActive } }); await loadEmployees(); })}>{x.isActive ? "Remove from payroll" : "Put back"}</button>
                </div></td>
              </tr>))}</tbody>
          </table></div>
        </>)}

        {tab === "runs" && !run && (<>
          <form onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await req<{ id: string }>("/runs", { method: "POST", body: { period } }); await loadRuns(); await openRun(r.data!.id); }); }} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
            <input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} required aria-label="Month" />
            <button type="submit" className="button-primary" disabled={busy}>Prepare payroll for this month</button>
          </form>
          <div className="table-scroll"><table>
            <thead><tr><th>Month</th><th>Status</th><th>People</th><th>Net pay</th><th>Paid</th><th></th></tr></thead>
            <tbody>{runs.length === 0 ? <tr><td colSpan={6} className="empty-row">No payroll yet. Add employees, then prepare a month.</td></tr> : runs.map((r) => (
              <tr key={r.id}><td>{r.period}</td><td style={{ textTransform: "capitalize" }}>{r.status}</td><td>{r.employees}</td><td>KSh {amount(r.total)}</td><td>KSh {amount(r.paid)}</td><td><button type="button" className="button-secondary" onClick={() => void act(() => openRun(r.id))}>Open</button></td></tr>))}</tbody>
          </table></div>
        </>)}

        {tab === "runs" && run && (<>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
            <button type="button" className="button-secondary" onClick={() => { setRun(null); setReport(null); setPin(""); }}>← All payrolls</button>
            <strong>{run.period}</strong><span style={{ textTransform: "capitalize" }}>{run.status}</span><span>Net pay total KSh {amount(total)}</span>
            <button type="button" className="button-secondary" onClick={() => printPayslips(run, run.items)}>Print all payslips</button>
          </div>
          <div className="table-scroll"><table className="payroll-table">
            <thead><tr><th>Employee</th><th>Earnings</th><th>Deductions</th><th>Net pay</th><th>Payment</th></tr></thead>
            <tbody>{run.items.map((i) => {
              const draft = run.status === "draft";
              const field = (k: "allowances" | "advances" | "otherDeductions", label: string) => draft
                ? <label className="payroll-field">{label}<input type="number" min="0" step="any" inputMode="decimal" defaultValue={i[k] || ""} aria-label={`${label} for ${i.name}`} onBlur={(e) => { const v = Number(e.target.value || 0); if (v !== i[k]) void editItem(i, { [k]: v }); }} /></label>
                : i[k] > 0 ? <div className="customer-secondary-text">{label} {amount(i[k])}</div> : null;
              const statutory = i.nssf + i.shif + i.housingLevy + i.paye;
              return (
                <tr key={i.id}>
                  <td><strong>{i.name}</strong><div className="customer-secondary-text">{i.phone ?? "No phone number"}</div></td>
                  <td>KSh {amount(i.gross)}{field("allowances", "Allowances")}</td>
                  <td>
                    {statutory > 0 ? <>KSh {amount(statutory)}<div className="customer-secondary-text">NSSF {amount(i.nssf)} · SHIF {amount(i.shif)} · Housing {amount(i.housingLevy)} · PAYE {amount(i.paye)}</div></> : <span className="customer-secondary-text">No statutory deductions</span>}
                    {field("advances", "Advances")}{field("otherDeductions", "Other")}
                  </td>
                  <td><strong style={{ fontSize: 15 }}>KSh {amount(i.net)}</strong><div><button type="button" className="button-secondary payroll-mini" onClick={() => printPayslips(run, [i])}>Payslip</button></div></td>
                  <td>
                    <span className="payroll-status" style={{ color: COLOR[i.payStatus] }}>{STATUS[i.payStatus]}</span>
                    {i.payMethod && <div className="customer-secondary-text">{i.payMethod === "b2c" ? "M-PESA" : "Marked by you"}{i.receipt ? ` · ${i.receipt}` : ""}</div>}
                    {i.failureReason && i.payStatus !== "paid" && <div className="customer-secondary-text">{i.failureReason}</div>}
                    {run.status === "approved" && i.payStatus !== "paid" && (
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 6 }}>
                        <button type="button" className="button-secondary payroll-mini" disabled={busy} onClick={() => void act(async () => { needPin(); await req(`/runs/${run.id}/items/${i.id}/mark`, { method: "POST", body: { ...pinBody(), paid: true } }); await refreshRun(); }, "Marked as paid")}>Mark paid</button>
                        {(i.payStatus === "unknown" || i.payStatus === "processing") && <button type="button" className="button-secondary payroll-mini" disabled={busy} onClick={() => void act(async () => { needPin(); await req(`/runs/${run.id}/items/${i.id}/mark`, { method: "POST", body: { ...pinBody(), paid: false } }); await refreshRun(); }, "Marked as not paid")}>Not paid</button>}
                      </div>)}
                  </td>
                </tr>);
            })}</tbody>
          </table></div>

          {run.status === "draft" && (
            <div style={{ marginTop: 12, display: "grid", gap: 8, maxWidth: 420 }}>
              <p style={{ fontSize: 13, margin: 0 }}>Check the figures, add allowances or advances, then approve. Deduction rates are calculated for you but must be confirmed by your accountant.</p>
              <input type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} placeholder="Payout PIN (6 digits)" aria-label="Payout PIN" autoComplete="off" />
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" className="button-primary" disabled={busy} onClick={() => void act(async () => { needPin(); await req(`/runs/${run.id}/approve`, { method: "POST", body: pinBody() }); setPin(""); await refreshRun(); }, "Payroll approved")}>Approve payroll</button>
                <button type="button" className="button-secondary" disabled={busy} onClick={() => void act(async () => { await req(`/runs/${run.id}/cancel`, { method: "POST" }); setRun(null); await loadRuns(); }, "Payroll cancelled")}>Cancel payroll</button>
              </div>
            </div>)}

          {run.status === "approved" && (
            <div style={{ marginTop: 12, display: "grid", gap: 8, maxWidth: 460 }}>
              {settings?.enabled
                ? <p style={{ fontSize: 13, margin: 0 }}>Paying sends KSh {amount(unpaid.reduce((n, i) => n + i.net, 0))} to {unpaid.length} {unpaid.length === 1 ? "person" : "people"} from your M-PESA shortcode. Sent today so far: KSh {amount(settings.paidToday)} of KSh {amount(settings.dailyLimit)}. A payment cannot be recalled once sent.</p>
                : <p style={{ fontSize: 13, margin: 0 }}>M-PESA payouts are off, so pay in your own way and use "Mark paid", or set up payouts under Payout settings.</p>}
              <input type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} placeholder="Payout PIN (6 digits)" aria-label="Payout PIN" autoComplete="off" />
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {settings?.enabled && <button type="button" className="button-primary" disabled={busy || unpaid.length === 0} onClick={() => void act(async () => { needPin(); setReport((await req<PayReport>(`/runs/${run.id}/pay`, { method: "POST", body: pinBody() })).data ?? null); setPin(""); await refreshRun(); await loadSettings(); })}>Pay salaries by M-PESA</button>}
                <button type="button" className="button-secondary" disabled={busy} onClick={() => void refreshRun()}>Refresh status</button>
              </div>
              {report && (
                <div style={{ border: "1px solid #dfe7e1", borderRadius: 8, padding: 10, fontSize: 13 }}>
                  <div><strong>{report.sent}</strong> sent to Safaricom. Final status appears here when M-PESA confirms (use Refresh status).</div>
                  {report.skipped.map((s) => <div key={s.name}>Skipped {s.name}: {s.reason}</div>)}
                  {report.failed.map((s) => <div key={s.name} style={{ color: "#b42318" }}>{s.name}: {s.reason}</div>)}
                </div>)}
            </div>)}
        </>)}

        {tab === "settings" && settings && (
          <div style={{ display: "grid", gap: 16, maxWidth: 560 }}>
            <form onSubmit={(e) => { e.preventDefault(); void act(async () => { await req("/pin", { method: "PUT", body: { pin: set.newPin, currentPin: set.currentPin } }); setSet({ ...set, newPin: "", currentPin: "" }); await loadSettings(); }, "Payout PIN saved"); }} style={{ display: "grid", gap: 8 }}>
              <h3 style={{ margin: 0 }}>Payout PIN</h3>
              <p style={{ fontSize: 13, margin: 0 }}>Approving a payroll and sending money both need this 6-digit PIN. Five wrong tries lock payouts for 15 minutes. The voice assistant can never pay anyone.</p>
              {settings.hasPin && <input type="password" inputMode="numeric" maxLength={6} value={set.currentPin} onChange={(e) => setSet({ ...set, currentPin: e.target.value.replace(/\D/g, "") })} placeholder="Current PIN" aria-label="Current PIN" autoComplete="off" />}
              <input type="password" inputMode="numeric" maxLength={6} value={set.newPin} onChange={(e) => setSet({ ...set, newPin: e.target.value.replace(/\D/g, "") })} placeholder={settings.hasPin ? "New PIN (6 digits)" : "Choose a PIN (6 digits)"} aria-label="New PIN" autoComplete="off" required />
              <button type="submit" className="button-primary" disabled={busy}>{settings.hasPin ? "Change PIN" : "Set PIN"}</button>
            </form>

            <form onSubmit={(e) => { e.preventDefault(); void act(async () => { await req("/settings", { method: "PUT", body: { pin, environment: set.environment, shortcode: set.shortcode, initiator: set.initiator, consumerKey: set.consumerKey, consumerSecret: set.consumerSecret, securityCredential: set.securityCredential, dailyLimit: Number(set.dailyLimit), perPaymentLimit: Number(set.perPaymentLimit) } }); setSet({ ...set, consumerKey: "", consumerSecret: "", securityCredential: "" }); setPin(""); await loadSettings(); }, "Payout settings saved. Test the connection, then switch payouts on."); }} style={{ display: "grid", gap: 8 }}>
              <h3 style={{ margin: 0 }}>M-PESA salary payouts (B2C)</h3>
              <p style={{ fontSize: 13, margin: 0 }}>Needs a Safaricom B2C-enabled shortcode, an API initiator, and money (float) in the account. Start in sandbox. Credentials are stored encrypted and never shown again.</p>
              <select value={set.environment} onChange={(e) => setSet({ ...set, environment: e.target.value })} aria-label="Environment"><option value="sandbox">Sandbox (testing, no real money)</option><option value="production">Production (real money)</option></select>
              <input value={set.shortcode} onChange={(e) => setSet({ ...set, shortcode: e.target.value })} placeholder="B2C shortcode" inputMode="numeric" aria-label="Shortcode" />
              <input value={set.initiator} onChange={(e) => setSet({ ...set, initiator: e.target.value })} placeholder="Initiator name" aria-label="Initiator name" />
              <input type="password" value={set.consumerKey} onChange={(e) => setSet({ ...set, consumerKey: e.target.value })} placeholder={settings.hasConsumerKey ? "Consumer key (saved, type to replace)" : "Consumer key"} aria-label="Consumer key" autoComplete="off" />
              <input type="password" value={set.consumerSecret} onChange={(e) => setSet({ ...set, consumerSecret: e.target.value })} placeholder={settings.hasConsumerSecret ? "Consumer secret (saved, type to replace)" : "Consumer secret"} aria-label="Consumer secret" autoComplete="off" />
              <input type="password" value={set.securityCredential} onChange={(e) => setSet({ ...set, securityCredential: e.target.value })} placeholder={settings.hasSecurityCredential ? "Security credential (saved, type to replace)" : "Security credential (encrypted initiator password)"} aria-label="Security credential" autoComplete="off" />
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <label style={{ fontSize: 13 }}>Most per person (KSh)<input type="number" min="1" value={set.perPaymentLimit} onChange={(e) => setSet({ ...set, perPaymentLimit: e.target.value })} style={{ display: "block" }} /></label>
                <label style={{ fontSize: 13 }}>Most per day (KSh)<input type="number" min="1" value={set.dailyLimit} onChange={(e) => setSet({ ...set, dailyLimit: e.target.value })} style={{ display: "block" }} /></label>
              </div>
              <input type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} placeholder="Payout PIN to confirm changes" aria-label="Payout PIN" autoComplete="off" />
              <button type="submit" className="button-primary" disabled={busy || !settings.hasPin}>Save payout settings</button>
              {!settings.hasPin && <span style={{ fontSize: 12 }}>Set your payout PIN first.</span>}
              <div style={{ fontSize: 12, wordBreak: "break-all" }}>
                <div>Result address for Safaricom: {settings.resultUrl ?? "not available (server public HTTPS address is not set)"}</div>
                <div>Timeout address for Safaricom: {settings.timeoutUrl ?? "not available"}</div>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="button-secondary" disabled={busy} onClick={() => void act(async () => { await req("/settings/test", { method: "POST" }); }, "Safaricom accepted the saved credentials")}>Test connection</button>
                <button type="button" className={settings.enabled ? "button-secondary" : "button-primary"} disabled={busy} onClick={() => void act(async () => { needPin(); await req("/settings", { method: "PUT", body: { pin, enabled: !settings.enabled } }); setPin(""); await loadSettings(); }, settings.enabled ? "Payouts switched off" : "Payouts switched on")}>{settings.enabled ? "Switch payouts off" : "Switch payouts on"}</button>
              </div>
              <span style={{ fontSize: 12 }}>Payouts are {settings.enabled ? "ON" : "OFF"} ({settings.environment}). Saving new credentials switches payouts off until you test and switch them on again.</span>
            </form>
          </div>)}
      </article>
    </section>
  );
}
