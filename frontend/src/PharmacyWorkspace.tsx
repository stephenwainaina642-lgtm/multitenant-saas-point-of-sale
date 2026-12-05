import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { useNotify } from "./useNotify";

type Batch = { id: string; productId: string; productName: string; batchNo: string; expiryDate: string; received: number; remaining: number; supplier: string | null; daysLeft: number; status: "expired" | "expiring" | "ok" };
type Item = { id: string; name: string; stock: number; batched?: number; tracksStock: boolean; genericName: string | null; strength: string | null; dosageForm: string | null; requiresPrescription: boolean; controlled: boolean; shaCode: string | null };
type Row = { date: string; product: string; genericName: string | null; strength: string | null; quantity: number; batchNo: string | null; patientName: string | null; patientIdNo: string | null; shaMemberNo: string | null; prescriber: string | null; prescriberRegNo: string | null; prescriptionRef: string | null; receiptNumber: string | null; controlled: boolean; shaCode: string | null };
type Claim = { id: string; shaMemberNo: string; amount: number; status: string; claimRef: string | null; paidAmount: number | null; note: string | null; createdAt: string; receiptNumber: string; patient: string | null };
type Tab = "batches" | "drugs" | "register" | "claims";
const TABS: { id: Tab; label: string }[] = [{ id: "batches", label: "Batches & expiry" }, { id: "drugs", label: "Drug details" }, { id: "register", label: "Dispensing register" }, { id: "claims", label: "SHA claims" }];
const today = () => new Date().toISOString().slice(0, 10);
const first = () => today().slice(0, 8) + "01";

export type Dispensing = { patientName: string; patientIdNo: string; shaMemberNo: string; prescriber: string; prescriberRegNo: string; prescriptionRef: string };
export const emptyDispensing: Dispensing = { patientName: "", patientIdNo: "", shaMemberNo: "", prescriber: "", prescriberRegNo: "", prescriptionRef: "" };

/** Ids of products that need a prescription, for the till. Empty (and no request) when the business has no pharmacy module. */
export async function loadRxProducts(token: string, businessId: string): Promise<Map<string, boolean>> {
  const r = await apiRequest<Item[]>("/pharmacy/items", { token, businessId });
  return new Map((r.data ?? []).filter((i) => i.requiresPrescription).map((i) => [i.id, i.controlled]));
}

/** Patient and prescriber details the till asks for when the cart holds a prescription-only item. */
export function DispensingForm({ value, onChange, controlled }: { value: Dispensing; onChange: (v: Dispensing) => void; controlled: boolean }) {
  const set = (k: keyof Dispensing) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value });
  return (
    <fieldset style={{ border: "1px solid #dfe7e1", borderRadius: 8, padding: 10, display: "grid", gap: 6 }}>
      <legend style={{ fontSize: 12, color: "#6b7a70" }}>Prescription details (required for this item)</legend>
      <input value={value.patientName} onChange={set("patientName")} placeholder="Patient name" maxLength={255} aria-label="Patient name" />
      <input value={value.patientIdNo} onChange={set("patientIdNo")} placeholder={controlled ? "Patient ID number (required)" : "Patient ID number"} maxLength={60} aria-label="Patient ID number" />
      <input value={value.shaMemberNo} onChange={set("shaMemberNo")} placeholder="SHA member number (if covered)" maxLength={60} aria-label="SHA member number" />
      <input value={value.prescriber} onChange={set("prescriber")} placeholder="Prescriber (doctor)" maxLength={255} aria-label="Prescriber" />
      <input value={value.prescriberRegNo} onChange={set("prescriberRegNo")} placeholder="Prescriber registration no." maxLength={60} aria-label="Prescriber registration number" />
      <input value={value.prescriptionRef} onChange={set("prescriptionRef")} placeholder="Prescription number" maxLength={100} aria-label="Prescription number" />
    </fieldset>
  );
}

export default function PharmacyWorkspace() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const canEdit = can("inventory.adjust");
  const [tab, setTab] = useState<Tab>("batches");
  const [batches, setBatches] = useState<Batch[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useNotify(error, message);
  const [busy, setBusy] = useState(false);
  const [showEmpty, setShowEmpty] = useState(false);
  const [from, setFrom] = useState(first());
  const [to, setTo] = useState(today());
  const [controlledOnly, setControlledOnly] = useState(false);
  const [rec, setRec] = useState({ productId: "", batchNo: "", quantity: "", expiryDate: "", supplier: "" });
  const [edit, setEdit] = useState<Item | null>(null);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [totals, setTotals] = useState<Record<string, { count: number; amount: number }>>({});
  const [claimFilter, setClaimFilter] = useState("");
  const [acting, setActing] = useState<{ id: string; to: "submitted" | "paid" | "rejected" } | null>(null);
  const [form, setForm] = useState({ claimRef: "", paidAmount: "", note: "" });

  const req = useCallback(<T,>(path: string, opts: { method?: string; body?: unknown } = {}) => apiRequest<T>(path, { token, businessId, ...opts } as never), [token, businessId]);
  const load = useCallback(async () => {
    try {
      if (tab === "batches") { setBatches((await req<Batch[]>(`/pharmacy/batches${showEmpty ? "?all=true" : ""}`)).data ?? []); setItems((await req<Item[]>("/pharmacy/items")).data ?? []); }
      if (tab === "drugs") setItems((await req<Item[]>("/pharmacy/items")).data ?? []);
      if (tab === "claims") { const c = (await req<{ totals: Record<string, { count: number; amount: number }>; claims: Claim[] }>(`/pharmacy/claims${claimFilter ? `?status=${claimFilter}` : ""}`)).data; setClaims(c?.claims ?? []); setTotals(c?.totals ?? {}); }
      if (tab === "register") setRows((await req<Row[]>(`/pharmacy/dispensing?from=${from}&to=${to}${controlledOnly ? "&controlled=true" : ""}`)).data ?? []);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load."); }
  }, [tab, showEmpty, from, to, controlledOnly, claimFilter, req]);
  useEffect(() => { void load(); }, [load]);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setError(""); setMessage("");
    try { await fn(); setMessage(done); await load(); } catch (e) { setError(e instanceof Error ? e.message : "That did not work."); } finally { setBusy(false); }
  }

  const expired = batches.filter((b) => b.status === "expired" && b.remaining > 0);
  const expiring = batches.filter((b) => b.status === "expiring");
  const unbatched = items.filter((i) => i.tracksStock && batches.some((b) => b.productId === i.id) && i.stock - (i.batched ?? 0) > 0.0005);
  const stockable = useMemo(() => items.filter((i) => i.tracksStock), [items]);

  function exportCsv() {
    const head = ["Date", "Receipt", "Drug", "Generic name", "Strength", "SHA code", "Quantity", "Batch", "Patient", "Patient ID", "SHA member no.", "Prescriber", "Prescriber reg. no.", "Prescription no.", "Controlled"];
    const cell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const body = rows.map((r) => [r.date.slice(0, 10), r.receiptNumber, r.product, r.genericName, r.strength, r.shaCode, r.quantity, r.batchNo, r.patientName, r.patientIdNo, r.shaMemberNo, r.prescriber, r.prescriberRegNo, r.prescriptionRef, r.controlled ? "Yes" : ""].map(cell).join(","));
    const blob = new Blob(["﻿" + [head.map(cell).join(","), ...body].join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `dispensing-${from}-to-${to}.csv`; a.click(); URL.revokeObjectURL(a.href);
  }

  const pill = (b: Batch) => b.status === "expired" ? { c: "#b42318", t: "Expired" } : b.status === "expiring" ? { c: "#b54708", t: `${b.daysLeft} days left` } : { c: "#067647", t: `${b.daysLeft} days left` };

  return (
    <section style={{ display: "grid", gap: 16 }}>
      <article className="panel" style={{ padding: 24 }}>
        <div className="panel-heading"><div><h2>Pharmacy</h2><p>Batches and expiry, prescription-only medicines, and the dispensing register. The oldest batch is sold first.</p></div></div>
        <div style={{ display: "flex", gap: 8, margin: "12px 0", flexWrap: "wrap" }}>
          {TABS.map((x) => <button key={x.id} type="button" className={tab === x.id ? "button-primary" : "button-secondary"} onClick={() => setTab(x.id)}>{x.label}</button>)}
        </div>

        {tab === "batches" && (<>
          {(expired.length > 0 || expiring.length > 0) && (
            <div style={{ border: "1px solid #f3c98b", background: "#fffaf0", borderRadius: 8, padding: 12, marginBottom: 12 }}>
              {expired.length > 0 && <div style={{ color: "#b42318", fontWeight: 600 }}>{expired.length} expired batch{expired.length > 1 ? "es" : ""} still in stock: {expired.map((b) => `${b.productName} (${b.batchNo})`).join(", ")}. Take {expired.length > 1 ? "them" : "it"} off the shelf and adjust stock.</div>}
              {expiring.length > 0 && <div style={{ color: "#b54708" }}>{expiring.length} batch{expiring.length > 1 ? "es" : ""} expire within 90 days: {expiring.map((b) => `${b.productName} (${b.batchNo})`).join(", ")}.</div>}
            </div>
          )}
          {unbatched.length > 0 && (
            <div style={{ border: "1px solid #dfe7e1", borderRadius: 8, padding: 12, marginBottom: 12, fontSize: 13 }}>
              Stock with no batch recorded (expiry unknown): {unbatched.map((i) => `${i.name} (${Math.round((i.stock - (i.batched ?? 0)) * 1000) / 1000})`).join(", ")}. Receive a batch to track these, or ignore if the stock is old.
            </div>
          )}
          {canEdit && (
            <form onSubmit={(e) => { e.preventDefault(); void act(async () => { await req("/pharmacy/batches", { method: "POST", body: { ...rec, quantity: Number(rec.quantity) } }); setRec({ productId: "", batchNo: "", quantity: "", expiryDate: "", supplier: "" }); }, "Batch received into stock."); }} style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", alignItems: "end", marginBottom: 12 }}>
              <select value={rec.productId} onChange={(e) => setRec({ ...rec, productId: e.target.value })} required aria-label="Medicine"><option value="">Medicine...</option>{stockable.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select>
              <input value={rec.batchNo} onChange={(e) => setRec({ ...rec, batchNo: e.target.value })} placeholder="Batch no." maxLength={100} required aria-label="Batch number" />
              <input type="number" min="0" step="any" inputMode="decimal" value={rec.quantity} onChange={(e) => setRec({ ...rec, quantity: e.target.value })} placeholder="Quantity" required aria-label="Quantity" />
              <input type="date" value={rec.expiryDate} onChange={(e) => setRec({ ...rec, expiryDate: e.target.value })} required aria-label="Expiry date" />
              <input value={rec.supplier} onChange={(e) => setRec({ ...rec, supplier: e.target.value })} placeholder="Supplier (optional)" maxLength={255} aria-label="Supplier" />
              <button type="submit" className="button-primary" disabled={busy}>{busy ? "Saving..." : "Receive batch"}</button>
            </form>
          )}
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}><input type="checkbox" checked={showEmpty} onChange={(e) => setShowEmpty(e.target.checked)} /> Show finished batches</label>
          <div className="table-scroll"><table>
            <thead><tr><th>Medicine</th><th>Batch</th><th>Expiry</th><th>Left</th><th>Received</th><th>Supplier</th></tr></thead>
            <tbody>{batches.length === 0 ? <tr><td colSpan={6} className="empty-row">No batches yet. Receive a batch above to start tracking expiry.</td></tr>
              : batches.map((b) => { const p = pill(b); return (
                <tr key={b.id}><td>{b.productName}</td><td>{b.batchNo}</td><td>{b.expiryDate} <span style={{ color: p.c, fontWeight: 600, fontSize: 12 }}>{p.t}</span></td><td><strong>{b.remaining}</strong></td><td>{b.received}</td><td>{b.supplier ?? "-"}</td></tr>); })}</tbody>
          </table></div>
        </>)}

        {tab === "drugs" && (
          <div className="table-scroll"><table>
            <thead><tr><th>Medicine</th><th>Generic / strength</th><th>Rules</th><th>SHA code</th><th></th></tr></thead>
            <tbody>{items.length === 0 ? <tr><td colSpan={5} className="empty-row">Add medicines under Products first, then set their details here.</td></tr>
              : items.map((i) => (
                <tr key={i.id}>
                  <td>{i.name}</td>
                  <td>{[i.genericName, i.strength, i.dosageForm].filter(Boolean).join(" · ") || "-"}</td>
                  <td>{i.controlled ? <strong style={{ color: "#b42318" }}>Controlled</strong> : i.requiresPrescription ? <strong style={{ color: "#b54708" }}>Prescription only</strong> : "Over the counter"}</td>
                  <td>{i.shaCode ?? "-"}</td>
                  <td>{canEdit && <button type="button" className="button-secondary" onClick={() => setEdit({ ...i })}>Edit</button>}</td>
                </tr>))}</tbody>
          </table></div>
        )}
        {tab === "drugs" && edit && (
          <form onSubmit={(e) => { e.preventDefault(); void act(async () => { await req(`/pharmacy/items/${edit.id}`, { method: "PUT", body: edit }); setEdit(null); }, "Drug details saved."); }} style={{ display: "grid", gap: 8, marginTop: 12, maxWidth: 420 }}>
            <strong>{edit.name}</strong>
            <input value={edit.genericName ?? ""} onChange={(e) => setEdit({ ...edit, genericName: e.target.value })} placeholder="Generic name" maxLength={255} aria-label="Generic name" />
            <input value={edit.strength ?? ""} onChange={(e) => setEdit({ ...edit, strength: e.target.value })} placeholder="Strength, e.g. 500mg" maxLength={100} aria-label="Strength" />
            <input value={edit.dosageForm ?? ""} onChange={(e) => setEdit({ ...edit, dosageForm: e.target.value })} placeholder="Form, e.g. tablet, syrup" maxLength={100} aria-label="Dosage form" />
            <input value={edit.shaCode ?? ""} onChange={(e) => setEdit({ ...edit, shaCode: e.target.value })} placeholder="SHA drug code" maxLength={60} aria-label="SHA drug code" />
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={edit.requiresPrescription || edit.controlled} disabled={edit.controlled} onChange={(e) => setEdit({ ...edit, requiresPrescription: e.target.checked })} /> Prescription only</label>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={edit.controlled} onChange={(e) => setEdit({ ...edit, controlled: e.target.checked, requiresPrescription: e.target.checked || edit.requiresPrescription })} /> Controlled drug (also needs the patient's ID)</label>
            <div style={{ display: "flex", gap: 8 }}><button type="submit" className="button-primary" disabled={busy}>{busy ? "Saving..." : "Save"}</button><button type="button" className="button-secondary" onClick={() => setEdit(null)}>Close</button></div>
          </form>
        )}

        {tab === "claims" && (<>
          <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", marginBottom: 12 }}>
            {(["pending", "submitted", "paid", "rejected"] as const).map((k) => (
              <button key={k} type="button" className={claimFilter === k ? "button-primary" : "button-secondary"} onClick={() => setClaimFilter(claimFilter === k ? "" : k)} aria-pressed={claimFilter === k}
                style={{ display: "grid", gap: 4, justifyItems: "start", textAlign: "left", height: "auto", minHeight: 0, padding: "10px 14px", whiteSpace: "normal", lineHeight: 1.3 }}>
                <span style={{ fontSize: 12, fontWeight: 500, textTransform: "capitalize" }}>{k === "pending" ? "To submit" : k === "submitted" ? "Waiting for SHA" : k}</span>
                <strong style={{ fontSize: 16 }}>KSh {(totals[k]?.amount ?? 0).toLocaleString("en-KE")}</strong>
                <span style={{ fontSize: 12, fontWeight: 500 }}>{totals[k]?.count ?? 0} {(totals[k]?.count ?? 0) === 1 ? "claim" : "claims"}</span>
              </button>
            ))}
          </div>
          <div className="table-scroll"><table>
            <thead><tr><th>Sale</th><th>Patient</th><th>SHA no.</th><th>SHA part</th><th>Status</th><th></th></tr></thead>
            <tbody>{claims.length === 0 ? <tr><td colSpan={6} className="empty-row">No SHA claims yet. At the till, tick "Patient covered by SHA" and enter what SHA pays.</td></tr>
              : claims.map((c) => (
                <tr key={c.id}>
                  <td>{c.receiptNumber}<div className="customer-secondary-text">{c.createdAt.slice(0, 10)}</div></td>
                  <td>{c.patient ?? "-"}</td><td>{c.shaMemberNo}</td>
                  <td><strong>KSh {c.amount.toLocaleString("en-KE")}</strong>{c.paidAmount !== null && c.status === "paid" ? <div className="customer-secondary-text">paid {c.paidAmount.toLocaleString("en-KE")}</div> : null}</td>
                  <td style={{ textTransform: "capitalize" }}>{c.status}{c.claimRef ? <div className="customer-secondary-text">{c.claimRef}</div> : null}{c.note ? <div className="customer-secondary-text">{c.note}</div> : null}</td>
                  <td>{can("payments.create") && (c.status === "pending" || c.status === "submitted" || c.status === "rejected") && (
                    acting?.id === c.id ? (
                      <form style={{ display: "grid", gap: 6 }} onSubmit={(e) => { e.preventDefault(); void act(async () => { await req(`/pharmacy/claims/${c.id}/status`, { method: "POST", body: { status: acting.to, claimRef: form.claimRef, note: form.note, ...(acting.to === "paid" && form.paidAmount !== "" && { paidAmount: Number(form.paidAmount) }) } }); setActing(null); setForm({ claimRef: "", paidAmount: "", note: "" }); }, "Claim updated."); }}>
                        <input value={form.claimRef} onChange={(e) => setForm({ ...form, claimRef: e.target.value })} placeholder="SHA claim number" maxLength={100} aria-label="SHA claim number" />
                        {acting.to === "paid" && <input type="number" min="0" step="0.01" inputMode="decimal" value={form.paidAmount} onChange={(e) => setForm({ ...form, paidAmount: e.target.value })} placeholder={`Amount received (default ${c.amount})`} aria-label="Amount received" />}
                        {acting.to === "rejected" && <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Why SHA rejected it" maxLength={500} required aria-label="Rejection reason" />}
                        <div style={{ display: "flex", gap: 6 }}><button type="submit" className="button-primary" disabled={busy}>Save</button><button type="button" className="button-secondary" onClick={() => setActing(null)}>Close</button></div>
                      </form>
                    ) : (
                      <div style={{ display: "grid", gap: 6 }}>
                        {c.status !== "submitted" && <button type="button" className="button-secondary" onClick={() => setActing({ id: c.id, to: "submitted" })}>{c.status === "rejected" ? "Resubmit" : "Mark submitted"}</button>}
                        {c.status !== "rejected" && <button type="button" className="button-primary" onClick={() => setActing({ id: c.id, to: "paid" })}>SHA paid</button>}
                        {c.status !== "rejected" && <button type="button" className="button-secondary" onClick={() => setActing({ id: c.id, to: "rejected" })}>Rejected</button>}
                      </div>
                    ))}</td>
                </tr>))}</tbody>
          </table></div>
        </>)}

        {tab === "register" && (<>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
            <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
            <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} aria-label="To" />
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}><input type="checkbox" checked={controlledOnly} onChange={(e) => setControlledOnly(e.target.checked)} /> Controlled drugs only</label>
            <button type="button" className="button-primary" disabled={rows.length === 0} onClick={exportCsv}>Download for SHA claims (CSV)</button>
          </div>
          <div className="table-scroll"><table>
            <thead><tr><th>Date</th><th>Medicine</th><th>Qty</th><th>Batch</th><th>Patient</th><th>SHA no.</th><th>Prescriber</th></tr></thead>
            <tbody>{rows.length === 0 ? <tr><td colSpan={7} className="empty-row">No prescription items dispensed in this period.</td></tr>
              : rows.map((r, n) => (
                <tr key={n}><td>{r.date.slice(0, 10)}</td><td>{r.product}{r.controlled ? <span style={{ color: "#b42318", fontSize: 12 }}> controlled</span> : null}<div className="customer-secondary-text">{r.receiptNumber}</div></td><td>{r.quantity}</td><td>{r.batchNo ?? "-"}</td>
                  <td>{r.patientName ?? "-"}{r.patientIdNo ? <div className="customer-secondary-text">ID {r.patientIdNo}</div> : null}</td><td>{r.shaMemberNo ?? "-"}</td><td>{r.prescriber ?? "-"}{r.prescriptionRef ? <div className="customer-secondary-text">Rx {r.prescriptionRef}</div> : null}</td></tr>))}</tbody>
          </table></div>
        </>)}
      </article>
    </section>
  );
}
