import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { money } from "./money";

/** Super Admin: revenue and customer numbers, all computed by the server from the platform's own records. */

type Report = {
  period: { from: string; to: string };
  summary: { mrr: number; arr: number; payingCustomers: number; collected: number; paymentsCount: number; refunded: number; refundedCount: number; pending: number; pendingCount: number; newCustomers: number; churned: number; churnRate: number | null; trialsEndingSoon: number };
  byStatus: Record<string, number>;
  byPlan: { plan: string; customers: number; mrr: number }[];
  byMethod: { name: string; amount: number; count: number }[];
  byPlanCollected: { name: string; amount: number; count: number }[];
  monthly: { m: string; total: number; n: number }[];
  upcoming: { businessId: string; business: string; plan: string; status: string; renewsOn: string | null; daysLeft: number | null; amount: number; billingCycle: string }[];
};
type ExportRow = { receiptNo: string | null; paidAt: string; business: string; plan: string | null; method: string; reference: string | null; amount: number; currency: string; status: string; periodFrom: string | null; periodTo: string | null };

const card: React.CSSProperties = { background: "#fff", border: "1px solid #dfe7e1", borderRadius: 12, padding: 16 };
const input: React.CSSProperties = { padding: "8px 10px", border: "1px solid #cfd9d2", borderRadius: 8, fontSize: 14, fontFamily: "inherit" };
const small: React.CSSProperties = { padding: "6px 10px", border: "1px solid #cfd9d2", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 12 };
const msg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
const day = (v: string | null) => (v ? new Date(v).toLocaleDateString("en-KE", { day: "2-digit", month: "short", year: "numeric" }) : "-");
const ymd = (d: Date) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 10); // Nairobi calendar day
const monthName = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString("en-KE", { month: "short", year: "2-digit" });
const STATUS: Record<string, string> = { trial: "Free trial", active: "Active", grace: "Grace period" };
const CYCLE: Record<string, string> = { monthly: "monthly", annual: "yearly" };
// A cell that starts with = + - @ can run as a formula in Excel, so it is prefixed with an apostrophe.
const csvCell = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s) && typeof v === "string") s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div style={{ ...card, padding: 14 }}>
      <div style={{ fontSize: 12, color: "#52625a" }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 800, color: "#14382a" }}>{value}</div>
      {note && <div style={{ fontSize: 11, color: "#6b7a70" }}>{note}</div>}
    </div>
  );
}

export function RevenueTab({ token }: { token: string }) {
  const today = ymd(new Date());
  const [from, setFrom] = useState(ymd(new Date(Date.now() - 89 * 86_400_000)));
  const [to, setTo] = useState(today);
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setData((await apiRequest<Report>(`/platform/revenue?from=${from}&to=${to}`, { token })).data ?? null); setError(""); } catch (e) { setError(msg(e)); }
  }, [token, from, to]);
  useEffect(() => { void load(); }, [load]);

  const preset = (days: number | "month") => {
    const end = new Date();
    setTo(ymd(end)); setFrom(days === "month" ? `${ymd(end).slice(0, 8)}01` : ymd(new Date(end.getTime() - (days - 1) * 86_400_000)));
  };
  async function exportCsv() {
    try {
      const rows = (await apiRequest<ExportRow[]>(`/platform/revenue/payments?from=${from}&to=${to}`, { token })).data ?? [];
      const head = ["Receipt", "Paid on", "Business", "Plan", "Method", "Reference", "Amount", "Currency", "Status", "Period from", "Period to"];
      const body = rows.map((r) => [r.receiptNo ?? "", day(r.paidAt), r.business, r.plan ?? "", r.method, r.reference ?? "", r.amount, r.currency, r.status, day(r.periodFrom), day(r.periodTo)]);
      const csv = [head, ...body].map((r) => r.map(csvCell).join(",")).join("\r\n");
      const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" }));
      const a = document.createElement("a"); a.href = url; a.download = `nexaPOS-payments-${from}-to-${to}.csv`; a.click(); URL.revokeObjectURL(url);
    } catch (e) { setError(msg(e)); }
  }

  const s = data?.summary;
  // Always 12 bars, oldest first, with 0 for months that had no payments.
  const months = (() => {
    const now = new Date(Date.now() + 3 * 3600_000); // Nairobi calendar month
    const got = new Map((data?.monthly ?? []).map((m) => [m.m, m.total]));
    return Array.from({ length: 12 }, (_, i) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (11 - i), 1)); const m = d.toISOString().slice(0, 7); return { m, total: got.get(m) ?? 0 }; });
  })();
  const maxMonth = Math.max(1, ...months.map((m) => m.total));
  const th: React.CSSProperties = { padding: "8px 12px", textAlign: "left", whiteSpace: "nowrap" };
  const td: React.CSSProperties = { padding: "8px 12px" };
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <label style={{ fontSize: 13 }}>From <input style={input} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
        <label style={{ fontSize: 13 }}>To <input style={input} type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} /></label>
        <button style={small} onClick={() => preset(30)}>Last 30 days</button>
        <button style={small} onClick={() => preset("month")}>This month</button>
        <button style={small} onClick={() => preset(90)}>Last 90 days</button>
        <button style={{ ...small, marginLeft: "auto" }} onClick={() => void exportCsv()}>Download payments (CSV)</button>
      </div>
      {error && <p role="alert" style={{ margin: 0, color: "#b3412f" }}>{error}</p>}
      {!data || !s ? <p style={{ color: "#6b7a70" }}>{error ? "" : "Loading..."}</p> : (
        <>
          <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
            <Tile label="Monthly recurring revenue" value={money(s.mrr)} note="paying customers, per month" />
            <Tile label="Yearly recurring revenue" value={money(s.arr)} note="monthly x 12" />
            <Tile label="Paying customers" value={String(s.payingCustomers)} note="active or in grace" />
            <Tile label="Collected in this period" value={money(s.collected)} note={`${s.paymentsCount} approved payment${s.paymentsCount === 1 ? "" : "s"}`} />
            <Tile label="Waiting for approval" value={money(s.pending)} note={`${s.pendingCount} payment${s.pendingCount === 1 ? "" : "s"}, not counted`} />
            <Tile label="Refunded in this period" value={money(s.refunded)} note={`${s.refundedCount} payment${s.refundedCount === 1 ? "" : "s"}, not counted`} />
            <Tile label="New customers" value={String(s.newCustomers)} note="subscriptions started" />
            <Tile label="Lost customers" value={String(s.churned)} note={s.churnRate == null ? "cancelled or expired" : `about ${s.churnRate}% (approximate)`} />
            <Tile label="Trials ending in 7 days" value={String(s.trialsEndingSoon)} />
          </div>

          <div style={card}>
            <h3 style={{ margin: "0 0 10px", fontSize: 15 }}>Money collected, last 12 months</h3>
            {data.monthly.length === 0 ? <p style={{ margin: 0, color: "#6b7a70", fontSize: 13 }}>No approved payments yet.</p> : (
              <div role="img" aria-label="Money collected per month" style={{ display: "flex", gap: 6, alignItems: "flex-end", height: 150, overflowX: "auto" }}>
                {months.map((m) => (
                  <div key={m.m} title={`${monthName(m.m)}: ${money(m.total)}`} style={{ flex: "1 0 38px", display: "grid", gap: 4, justifyItems: "center", alignContent: "end", height: "100%" }}>
                    <small style={{ fontSize: 10, color: "#52625a" }}>{m.total > 0 ? money(m.total) : ""}</small>
                    <div style={{ width: "100%", maxWidth: 40, height: `${Math.max(3, (m.total / maxMonth) * 100)}px`, background: "#176b4d", borderRadius: "4px 4px 0 0" }} />
                    <small style={{ fontSize: 10, color: "#6b7a70" }}>{monthName(m.m)}</small>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
            <div style={{ ...card, padding: 0, overflowX: "auto" }}>
              <h3 style={{ margin: 0, padding: "12px 12px 0", fontSize: 15 }}>Recurring revenue by plan</h3>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead><tr><th style={th}>Plan</th><th style={th}>Customers</th><th style={th}>Per month</th></tr></thead>
                <tbody>
                  {data.byPlan.map((p) => <tr key={p.plan} style={{ borderTop: "1px solid #e8eee9" }}><td style={td}>{p.plan}</td><td style={td}>{p.customers}</td><td style={td}>{money(p.mrr)}</td></tr>)}
                  {data.byPlan.length === 0 && <tr><td colSpan={3} style={{ ...td, color: "#6b7a70" }}>No paying customers yet.</td></tr>}
                </tbody>
              </table>
            </div>
            <div style={{ ...card, padding: 0, overflowX: "auto" }}>
              <h3 style={{ margin: 0, padding: "12px 12px 0", fontSize: 15 }}>Collected by payment method</h3>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead><tr><th style={th}>Method</th><th style={th}>Payments</th><th style={th}>Amount</th></tr></thead>
                <tbody>
                  {data.byMethod.map((p) => <tr key={p.name} style={{ borderTop: "1px solid #e8eee9" }}><td style={td}>{p.name === "mpesa" ? "M-Pesa" : p.name[0]!.toUpperCase() + p.name.slice(1)}</td><td style={td}>{p.count}</td><td style={td}>{money(p.amount)}</td></tr>)}
                  {data.byMethod.length === 0 && <tr><td colSpan={3} style={{ ...td, color: "#6b7a70" }}>No approved payments in this period.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          <div style={{ ...card, padding: 0, overflowX: "auto" }}>
            <h3 style={{ margin: 0, padding: "12px 12px 0", fontSize: 15 }}>Renewals due in the next 30 days</h3>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead><tr><th style={th}>Business</th><th style={th}>Plan</th><th style={th}>Status</th><th style={th}>Renews on</th><th style={th}>Amount</th></tr></thead>
              <tbody>
                {data.upcoming.map((u) => (
                  <tr key={u.businessId} style={{ borderTop: "1px solid #e8eee9" }}>
                    <td style={td}>{u.business}</td><td style={td}>{u.plan}</td><td style={td}>{STATUS[u.status] ?? u.status}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{day(u.renewsOn)}{u.daysLeft != null && <small style={{ color: u.daysLeft < 0 ? "#b3412f" : "#6b7a70" }}> ({u.daysLeft < 0 ? `${-u.daysLeft} day${u.daysLeft === -1 ? "" : "s"} late` : u.daysLeft === 0 ? "today" : `in ${u.daysLeft} day${u.daysLeft === 1 ? "" : "s"}`})</small>}</td>
                    <td style={td}>{money(u.amount)} {CYCLE[u.billingCycle] ?? ""}</td>
                  </tr>
                ))}
                {data.upcoming.length === 0 && <tr><td colSpan={5} style={{ ...td, color: "#6b7a70" }}>Nothing is due in the next 30 days.</td></tr>}
              </tbody>
            </table>
          </div>

          <small style={{ color: "#6b7a70", lineHeight: 1.5 }}>
            How these are worked out: collected money is approved payments by the date paid; refunds and payments waiting for approval are shown apart and are not counted. Recurring revenue counts customers whose subscription is working now (active or in grace) at their agreed price, with yearly prices divided by 12. Free trials, complimentary plans and one-time licences are not recurring and are left out. The lost-customer rate is lost customers divided by paying customers plus lost customers, so it is approximate.
          </small>
        </>
      )}
    </div>
  );
}
