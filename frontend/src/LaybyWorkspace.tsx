import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import { mpesaCodeError, normalizeMpesaCode } from "./mpesa";
import { useNotify } from "./useNotify";

type Layby = {
  id: string; receiptNumber: string; startedAt: string; status: string; total: string; amountPaid: string; balanceDue: string;
  dueDate: string | null; overdue: boolean; collectedAt: string | null; customer: { name: string; phone: string | null } | null; items: string;
};
type Tab = "open" | "collected" | "cancelled";
const TABS: { id: Tab; label: string }[] = [{ id: "open", label: "Open" }, { id: "collected", label: "Collected" }, { id: "cancelled", label: "Cancelled" }];

/** Goods held for customers who pay in parts. Stock was taken when the lay-by started; hand the goods over only when nothing is owed. */
export default function LaybyWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const [tab, setTab] = useState<Tab>("open");
  const [rows, setRows] = useState<Layby[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const [payingId, setPayingId] = useState<string | null>(null);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("cash");
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const [refundMethod, setRefundMethod] = useState("cash");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiRequest<Layby[]>(`/layby?status=${tab}`, { token, businessId });
      setRows(r.data ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load lay-bys.");
    } finally { setLoading(false); }
  }, [tab, token, businessId]);
  useEffect(() => { void load(); }, [load]);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setError(""); setMessage("");
    try { await fn(); setMessage(done); setPayingId(null); setCancelId(null); setAmount(""); setCode(""); setReason(""); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "That did not work."); }
    finally { setBusy(false); }
  }

  function pay(row: Layby) {
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0 || value > Number(row.balanceDue)) { setError(`Amount must be more than zero and at most ${money(Number(row.balanceDue))}.`); return; }
    if (method === "mpesa") { const p = mpesaCodeError(code); if (p) { setError(p); return; } }
    void act(() => apiRequest(`/layby/${row.id}/payments`, { method: "POST", token, businessId, body: { amount: value, method, ...(method === "mpesa" && { reference: normalizeMpesaCode(code) }) } }), "Payment recorded.");
  }

  return (
    <section style={{ display: "grid", gap: 16 }}>
      <article className="panel" style={{ padding: 24 }}>
        <div className="panel-heading">
          <div>
            <h2>Lay-by</h2>
            <p>Goods held for customers paying in parts. Start one at the till with "Lay-by (hold goods)". Stock is reserved straight away.</p>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, margin: "12px 0" }}>
          {TABS.map((x) => (
            <button key={x.id} type="button" className={tab === x.id ? "button-primary" : "button-secondary"} onClick={() => setTab(x.id)}>{x.label}</button>
          ))}
        </div>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Customer</th><th>Goods</th><th>Total</th><th>Paid</th><th>Balance</th><th>Due</th><th></th></tr></thead>
            <tbody>
              {loading ? <tr><td colSpan={7} className="empty-row">Loading...</td></tr>
                : rows.length === 0 ? <tr><td colSpan={7} className="empty-row">{tab === "open" ? "No open lay-bys. Start one at the till when a customer pays a deposit." : "Nothing here yet."}</td></tr>
                : rows.map((r) => (
                  <tr key={r.id}>
                    <td>{r.customer?.name ?? "-"}{r.customer?.phone ? <div className="customer-secondary-text">{r.customer.phone}</div> : null}<div className="customer-secondary-text">{r.receiptNumber}</div></td>
                    <td>{r.items}</td>
                    <td>{money(Number(r.total))}</td>
                    <td>{money(Number(r.amountPaid))}</td>
                    <td><strong>{money(Number(r.balanceDue))}</strong></td>
                    <td style={r.overdue ? { color: "#b42318", fontWeight: 600 } : undefined}>{r.dueDate ?? "-"}{r.overdue ? " (overdue)" : ""}</td>
                    <td>
                      {tab === "open" && (
                        <div style={{ display: "grid", gap: 6 }}>
                          {Number(r.balanceDue) > 0 ? (
                            can("payments.create") && payingId !== r.id && <button type="button" className="button-primary" onClick={() => { setPayingId(r.id); setCancelId(null); setAmount(r.balanceDue); }}>Add payment</button>
                          ) : (
                            <button type="button" className="button-primary" disabled={busy} onClick={() => act(() => apiRequest(`/layby/${r.id}/collect`, { method: "POST", token, businessId, body: {} }), "Goods handed over.")}>Hand over goods</button>
                          )}
                          {can("sales.void") && cancelId !== r.id && <button type="button" className="button-secondary" onClick={() => { setCancelId(r.id); setPayingId(null); }}>Cancel lay-by</button>}
                          {payingId === r.id && (
                            <div style={{ display: "grid", gap: 6 }}>
                              <input type="number" inputMode="decimal" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" />
                              <select value={method} onChange={(e) => setMethod(e.target.value)} aria-label="Payment method"><option value="cash">Cash</option><option value="mpesa">M-PESA</option><option value="card">Card</option><option value="bank">Bank</option></select>
                              {method === "mpesa" && <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="M-PESA code" maxLength={10} />}
                              <div style={{ display: "flex", gap: 6 }}>
                                <button type="button" className="button-primary" disabled={busy} onClick={() => pay(r)}>{busy ? "Saving..." : "Save payment"}</button>
                                <button type="button" className="button-secondary" onClick={() => setPayingId(null)}>Close</button>
                              </div>
                            </div>
                          )}
                          {cancelId === r.id && (
                            <div style={{ display: "grid", gap: 6 }}>
                              <small>Stock goes back. {Number(r.amountPaid) > 0 ? `${money(Number(r.amountPaid))} is refunded.` : ""}</small>
                              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason" maxLength={500} />
                              {Number(r.amountPaid) > 0 && <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)} aria-label="Refund method"><option value="cash">Refund in cash</option><option value="mpesa">Refund by M-PESA</option><option value="card">Refund to card</option><option value="bank">Refund by bank</option></select>}
                              <div style={{ display: "flex", gap: 6 }}>
                                <button type="button" className="button-primary" disabled={busy || !reason.trim()} onClick={() => act(() => apiRequest(`/sales/${r.id}/void`, { method: "POST", token, businessId, body: { reason: reason.trim(), refundMethod } }), "Lay-by cancelled.")}>Confirm cancel</button>
                                <button type="button" className="button-secondary" onClick={() => setCancelId(null)}>Keep it</button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </article>
    </section>
  );
}
