import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { money } from "./money";

type Side = { count: number; total: number; discount: number; itemsQty: number; taxable: Record<string, number>; tax: Record<string, number>; byPayment: Record<string, number> };
type Rep = {
  type: "X" | "Z"; zNo?: number; sinceZ?: number | null; etimsEnabled?: boolean; tradeName: string; pin: string; tisDesignation: string; generatedAt: string; periodStart: string | null; periodEnd: string;
  sales: Side; creditNotes: Side; netTotal: number; openingDeposit: number; copies: { count: number; total: number }; training: { count: number; total: number }; proforma: { count: number; total: number }; otherReductions: number; incompleteSales: number;
};
type Plu = { type: "PLU"; tradeName: string; pin: string; tisDesignation: string; periodStart: string; periodEnd: string; items: { itemCode: string; name: string; unitPrice: number; taxLabel: string; taxRate: number; quantitySold: number; amount: number; remainingStock: number | null }[] };
type ZRow = { zNo: number; periodEnd: string; salesTotal: number; salesCount: number; creditNotesTotal: number; creditNotesCount: number };
const when = (d: string | null) => (d ? new Date(d).toLocaleString("en-KE", { timeZone: "Africa/Nairobi" }) : "start");
const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const Row = ({ a, b }: { a: string; b: string }) => <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}><span>{a}</span><strong>{b}</strong></div>;

/** KRA X, Z and PLU reports for businesses using eTIMS. Shown on the Reports page once the business has the KRA eTIMS module. */
export default function EtimsReports() {
  const token = sessionStorage.getItem("pos_token") || "";
  const businessId = sessionStorage.getItem("pos_business_id") || "";
  const [show, setShow] = useState(false);
  const [rep, setRep] = useState<Rep | null>(null);
  const [plu, setPlu] = useState<Plu | null>(null);
  const [zs, setZs] = useState<ZRow[]>([]);
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const opts = { token, businessId };
  const loadZ = useCallback(() => apiRequest<ZRow[]>("/etims/reports/z", opts).then((r) => setZs(r.data ?? [])).catch(() => undefined), [token, businessId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    apiRequest<Rep>("/etims/reports/x", opts).then((r) => { if (r.data) setShow(true); /* the server only answers when the business has the KRA eTIMS module */ void loadZ(); }).catch(() => setShow(false));
  }, [token, businessId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run<T>(fn: () => Promise<T>) { setBusy(true); setErr(""); try { return await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "Something went wrong."); } finally { setBusy(false); } }
  const showX = () => run(async () => { const r = await apiRequest<Rep>("/etims/reports/x", opts); setPlu(null); setRep(r.data ?? null); });
  const closeDay = () => {
    if (!window.confirm("Close the day with a Z report? It is numbered and kept, and the next X report starts from now.")) return;
    return run(async () => { const r = await apiRequest<Rep>("/etims/reports/z", { ...opts, method: "POST", body: {} }); setPlu(null); setRep(r.data ?? null); void loadZ(); });
  };
  const openZ = (n: number) => run(async () => { const r = await apiRequest<Rep>(`/etims/reports/z/${n}`, opts); setPlu(null); setRep(r.data ?? null); });
  const showPlu = () => run(async () => { const r = await apiRequest<Plu>(`/etims/reports/plu?from=${from}&to=${to}`, opts); setRep(null); setPlu(r.data ?? null); });

  if (!show) return null;
  const head = (r: { tradeName: string; pin: string; tisDesignation: string }, title: string) => (
    <>
      <h3 style={{ textAlign: "center", margin: 0 }}>{title}</h3>
      <div style={{ textAlign: "center" }}>{r.tradeName} · PIN {r.pin}</div>
      <div style={{ textAlign: "center", fontSize: 12 }}>{r.tisDesignation}</div>
    </>
  );
  const section = (name: string, s: Side) => (
    <div style={{ display: "grid", gap: 2, borderTop: "1px dashed #999", paddingTop: 6 }}>
      <Row a={`${name} receipts`} b={String(s.count)} />
      <Row a={`${name} total (with tax)`} b={money(s.total)} />
      {Object.keys(s.taxable).filter((l) => s.taxable[l] || s.tax[l]).map((l) => <Row key={l} a={`Label ${l}: taxable / tax`} b={`${money(s.taxable[l]!)} / ${money(s.tax[l]!)}`} />)}
      {Object.entries(s.byPayment).map(([m, v]) => <Row key={m} a={`Paid by ${m}`} b={money(v)} />)}
    </div>
  );

  return (
    <article className="panel" style={{ padding: 24 }}>
      <div className="panel-heading no-print"><div><h2>KRA reports (eTIMS)</h2><p>X report: sales since the last Z. Z report: closes the day and is kept. PLU: items sold.</p></div></div>
      <div className="no-print" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
        <button type="button" className="pos-secondary-button" disabled={busy} onClick={showX}>X report</button>
        <button type="button" className="settings-save-button" disabled={busy} onClick={closeDay}>Close day (Z report)</button>
        <label className="inventory-field">PLU from<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="inventory-field">to<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" className="pos-secondary-button" disabled={busy} onClick={showPlu}>PLU report</button>
      </div>
      {err && <p role="alert" style={{ color: "#b42318" }}>{err}</p>}
      {zs.length > 0 && (
        <details className="no-print" style={{ marginTop: 10 }}>
          <summary>Earlier Z reports ({zs.length})</summary>
          {zs.map((z) => <div key={z.zNo}><button type="button" className="pos-secondary-button" onClick={() => openZ(z.zNo)}>Z {z.zNo}</button> {when(z.periodEnd)} · {z.salesCount} sales {money(z.salesTotal)}</div>)}
        </details>
      )}
      {rep && (
        <div className="sale-receipt thermal-ok" style={{ maxWidth: 420, margin: "14px auto 0", display: "grid", gap: 6, fontSize: 13 }}>
          {head(rep, rep.type === "Z" ? `Z REPORT No. ${rep.zNo}` : "X REPORT")}
          <Row a="From" b={when(rep.periodStart)} />
          <Row a="To" b={when(rep.periodEnd)} />
          {section("Sales (NS)", rep.sales)}
          {section("Credit notes (NC)", rep.creditNotes)}
          <div style={{ borderTop: "1px dashed #999", paddingTop: 6, display: "grid", gap: 2 }}>
            <Row a="Net sales" b={money(rep.netTotal)} />
            <Row a="Items sold" b={String(rep.sales.itemsQty)} />
            <Row a="All discounts" b={money(rep.sales.discount)} />
            <Row a="Opening deposit" b={money(rep.openingDeposit)} />
            <Row a="Copies (CS/CC)" b={`${rep.copies.count} · ${money(rep.copies.total)}`} />
            <Row a="Training (TS/TC)" b={`${rep.training.count} · ${money(rep.training.total)}`} />
            <Row a="Proforma (PS)" b={`${rep.proforma.count} · ${money(rep.proforma.total)}`} />
            <Row a="Other reductions" b={money(rep.otherReductions)} />
            <Row a="Incomplete sales" b={String(rep.incompleteSales)} />
          </div>
          <small style={{ textAlign: "center" }}>Printed {when(rep.generatedAt)}</small>
          <button type="button" className="sales-view-button no-print" onClick={() => window.print()}>Print</button>
        </div>
      )}
      {plu && (
        <div className="sale-receipt" style={{ maxWidth: 640, margin: "14px auto 0", display: "grid", gap: 6, fontSize: 13 }}>
          {head(plu, "PLU REPORT")}
          <Row a="From" b={when(plu.periodStart)} />
          <Row a="To" b={when(plu.periodEnd)} />
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><th align="left">Item</th><th align="right">Price</th><th align="right">Tax</th><th align="right">Qty</th><th align="right">Amount</th><th align="right">In stock</th></tr></thead>
            <tbody>{plu.items.map((i) => <tr key={i.itemCode}><td>{i.name}<br /><small>{i.itemCode}</small></td><td align="right">{money(i.unitPrice)}</td><td align="right">{i.taxRate}%</td><td align="right">{i.quantitySold}</td><td align="right">{money(i.amount)}</td><td align="right">{i.remainingStock ?? "-"}</td></tr>)}</tbody>
          </table>
          {plu.items.length === 0 && <small>No signed sales in these dates.</small>}
          <button type="button" className="sales-view-button no-print" onClick={() => window.print()}>Print</button>
        </div>
      )}
    </article>
  );
}
