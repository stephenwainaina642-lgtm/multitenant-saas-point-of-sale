import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import { useNotify } from "./useNotify";
import "./CreditWorkspace.css";

type Buckets = { current: string; d1_30: string; d31_60: string; d61_90: string; d90_plus: string };
type Cust = { id: string; name: string; phone: string | null; termsDays: number; creditLimit: string; invoices: number; total: string; overdue: string; oldestOverdueDays: number; buckets: Buckets };
type Ageing = { asOf: string; totals: Buckets & { total: string; overdue: string }; customers: Cust[] };
type StLine = { date: string; kind: "sale" | "payment"; reference: string; detail: string; debit: string; credit: string; balance: string };
type Statement = { customer: { id: string; name: string; phone: string | null; termsDays: number }; asOf: string; lines: StLine[]; outstanding: string; overdue: string };

const COLS: [keyof Buckets, string][] = [["current", "Not yet due"], ["d1_30", "1–30 days"], ["d31_60", "31–60"], ["d61_90", "61–90"], ["d90_plus", "Over 90"]];
const day = (iso: string) => new Date(iso).toLocaleDateString("en-KE", { day: "2-digit", month: "short", year: "numeric" });

/** "0712 000 111" / "+254712000111" -> "254712000111" for a wa.me link. Returns "" when it is not a usable number. */
export function whatsappNumber(phone: string | null): string {
  const d = (phone ?? "").replace(/[^\d]/g, "");
  if (/^0\d{9}$/.test(d)) return `254${d.slice(1)}`;
  if (/^254\d{9}$/.test(d)) return d;
  if (/^[17]\d{8}$/.test(d)) return `254${d}`;
  return "";
}

/** Who owes the shop money, how late it is, and a statement to print or send. */
export default function CreditWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const shop = sessionStorage.getItem("pos_business_name") || "Business";
  const manage = can("customers.manage");
  const [data, setData] = useState<Ageing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const [open, setOpen] = useState<Statement | null>(null);
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [terms, setTerms] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await apiRequest<Ageing>("/credit/ageing", { token, businessId });
      setData(r.data ?? null);
      setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load credit accounts"); }
    finally { setLoading(false); }
  }, [token, businessId]);
  useEffect(() => { void load(); }, [load]);

  async function showStatement(id: string) {
    try {
      const r = await apiRequest<Statement>(`/credit/statement/${id}`, { token, businessId });
      setOpen(r.data ?? null);
      setTerms(String(r.data?.customer.termsDays ?? 0));
    } catch (e) { setError(e instanceof Error ? e.message : "Could not open the statement"); }
  }

  async function saveTerms() {
    if (!open) return;
    try {
      await apiRequest(`/credit/terms/${open.customer.id}`, { method: "PUT", token, businessId, body: { termsDays: Number(terms) } });
      setMessage(`Terms for ${open.customer.name} set to ${Number(terms)} days`);
      await Promise.all([load(), showStatement(open.customer.id)]);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save the terms"); }
  }

  function reminder(c: { name: string; phone: string | null }, owed: string, overdue: string) {
    const late = Number(overdue) > 0;
    return `Hello ${c.name}, this is ${shop}. ${late ? `Your account has ${money(overdue)} overdue (total balance ${money(owed)}).` : `Your account balance is ${money(owed)}.`} Please settle when you can. Thank you.`;
  }
  const waLink = (c: { name: string; phone: string | null }, owed: string, overdue: string) => {
    const n = whatsappNumber(c.phone);
    return n ? `https://wa.me/${n}?text=${encodeURIComponent(reminder(c, owed, overdue))}` : "";
  };

  if (loading) return <p className="cr-empty">Loading credit accounts…</p>;
  const rows = (data?.customers ?? []).filter((c) => !onlyOverdue || Number(c.overdue) > 0);

  return (
    <section className="cr">
      <header className="cr-head">
        <p>Customers who owe you money, grouped by how late they are. Open a customer to set their payment terms, print a statement or send a WhatsApp reminder.</p>
      </header>

      {data && (
        <div className="cr-totals" role="group" aria-label="Totals">
          <div className="cr-total big"><span>Total owed</span><strong>{money(data.totals.total)}</strong></div>
          <div className={`cr-total big${Number(data.totals.overdue) > 0 ? " late" : ""}`}><span>Overdue</span><strong>{money(data.totals.overdue)}</strong></div>
          {COLS.map(([k, label]) => <div className="cr-total" key={k}><span>{label}</span><strong>{money(data.totals[k])}</strong></div>)}
        </div>
      )}

      <label className="cr-check"><input type="checkbox" checked={onlyOverdue} onChange={(e) => setOnlyOverdue(e.target.checked)} /> Show only customers with overdue amounts</label>

      {!rows.length ? (
        <p className="cr-empty">{onlyOverdue ? "No customer is overdue." : "Nobody owes you anything right now. Sales made on credit appear here."}</p>
      ) : (
        <div className="cr-scroll">
          <table className="cr-table">
            <thead><tr><th>Customer</th><th>Terms</th>{COLS.map(([k, l]) => <th key={k} className="num">{l}</th>)}<th className="num">Total</th><th /></tr></thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} className={Number(c.overdue) > 0 ? "late" : ""}>
                  <td><button type="button" className="cr-link" onClick={() => void showStatement(c.id)}>{c.name}</button>{c.phone && <small>{c.phone}</small>}</td>
                  <td>{c.termsDays ? `${c.termsDays} days` : "On the day"}</td>
                  {COLS.map(([k]) => <td key={k} className="num">{Number(c.buckets[k]) ? money(c.buckets[k]) : "–"}</td>)}
                  <td className="num"><strong>{money(c.total)}</strong></td>
                  <td className="cr-act">
                    {waLink(c, c.total, c.overdue) ? <a className="cr-wa" href={waLink(c, c.total, c.overdue)} target="_blank" rel="noreferrer">WhatsApp</a> : <span className="cr-muted">No phone</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open && (
        <div className="cr-modal" role="dialog" aria-modal="true" aria-label={`Statement for ${open.customer.name}`}>
          <div className="cr-card">
            <div className="cr-card-head no-print">
              <h3>{open.customer.name}</h3>
              <button type="button" className="cr-ghost" onClick={() => setOpen(null)}>Close</button>
            </div>
            <div className="cr-print">
              <h3 className="only-print">{shop}</h3>
              <p className="cr-sub">Account statement for <strong>{open.customer.name}</strong>{open.customer.phone ? ` · ${open.customer.phone}` : ""}<br />As at {day(open.asOf)}. Payment terms: {open.customer.termsDays ? `${open.customer.termsDays} days` : "due on the day of sale"}.</p>
              <div className="cr-scroll">
                <table className="cr-table st">
                  <thead><tr><th>Date</th><th>Reference</th><th /><th className="num">Charged</th><th className="num">Paid</th><th className="num">Balance</th></tr></thead>
                  <tbody>
                    {open.lines.map((l, i) => (
                      <tr key={i}><td>{day(l.date)}</td><td>{l.reference}</td><td>{l.detail}</td><td className="num">{Number(l.debit) ? money(l.debit) : ""}</td><td className="num">{Number(l.credit) ? money(l.credit) : ""}</td><td className="num">{money(l.balance)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="cr-owed">Amount owing: <strong>{money(open.outstanding)}</strong>{Number(open.overdue) > 0 && <> · of which overdue: <strong className="late">{money(open.overdue)}</strong></>}</p>
            </div>
            <div className="cr-actions no-print">
              {manage && (
                <span className="cr-terms">
                  <label>Payment terms (days)<input type="number" min={0} max={365} step={1} value={terms} onChange={(e) => setTerms(e.target.value)} /></label>
                  <button type="button" className="cr-ghost" onClick={() => void saveTerms()}>Save terms</button>
                </span>
              )}
              <button type="button" className="cr-ghost" onClick={() => window.print()}>Print statement</button>
              {waLink(open.customer, open.outstanding, open.overdue) && <a className="cr-main" href={waLink(open.customer, open.outstanding, open.overdue)} target="_blank" rel="noreferrer">Send on WhatsApp</a>}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
