import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import { apiRequest } from "./api/client";

type Doc = { status: "pending" | "signed"; invoiceNo: number; rcptNo: number | null; totalRcptNo: number | null; internalData: string | null; receiptSignature: string | null; sdcId: string | null; sdcDateTime: string | null; error: string | null };
export type EtimsStatus = { tin: string | null; bhfId: string; environment: "sandbox" | "live"; taxpayerName: string | null; sale: Doc | null; creditNote: Doc | null };

/** Link KRA's own QR scanner page understands: the PIN, branch and receipt signature run together. */
export const kraQrLink = (s: EtimsStatus, sig: string) =>
  `https://${s.environment === "live" ? "etims" : "etims-sbx"}.kra.go.ke/common/link/etims/receipt/indexEtimsReceptData?Data=${s.tin ?? ""}${s.bhfId}${sig}`;

/**
 * The KRA part of a receipt. While KRA has not signed, it says so and offers a retry: the receipt must not be printed or handed over until then.
 * `onState` tells the receipt whether printing is allowed. Nothing is shown (and printing stays allowed) for sales that never went to KRA.
 */
export default function EtimsBlock({ saleId, copy, onState }: { saleId?: string | null; copy?: boolean; onState?: (s: { needed: boolean; signed: boolean }) => void }) {
  const token = sessionStorage.getItem("pos_token") || "";
  const businessId = sessionStorage.getItem("pos_business_id") || "";
  const [st, setSt] = useState<EtimsStatus | null>(null);
  const [qr, setQr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (retry = false) => {
    if (!saleId) return;
    try {
      const r = await apiRequest<EtimsStatus>(`/etims/sales/${saleId}${retry ? "/retry" : ""}`, { method: retry ? "POST" : "GET", token, businessId });
      if (r.data) setSt(r.data);
    } catch { /* no access or offline: leave the receipt as it is */ }
  }, [saleId, token, businessId]);

  useEffect(() => { setSt(null); setQr(""); void load(); }, [load]);
  const sale = st?.sale ?? null;
  useEffect(() => {
    onState?.({ needed: Boolean(sale), signed: sale?.status === "signed" });
  }, [sale?.status, Boolean(sale), saleId]); // eslint-disable-line react-hooks/exhaustive-deps
  // While KRA has not answered, keep asking quietly.
  useEffect(() => {
    if (sale?.status !== "pending") return;
    const t = setInterval(() => void load(true), 15_000);
    return () => clearInterval(t);
  }, [sale?.status, load]);
  useEffect(() => {
    if (st && sale?.receiptSignature) QRCode.toDataURL(kraQrLink(st, sale.receiptSignature), { margin: 1, width: 160 }).then(setQr).catch(() => setQr(""));
  }, [st, sale?.receiptSignature]);

  if (!sale || !st) return null;
  if (sale.status === "pending") {
    return (
      <div className="no-print" role="alert" style={{ border: "1px solid #b54708", background: "#fffaeb", padding: 10, borderRadius: 6, margin: "10px 0" }}>
        <strong>Waiting for KRA to sign this receipt.</strong>
        <div style={{ fontSize: 13 }}>Do not give it to the customer yet. {sale.error ? `KRA said: ${sale.error}` : ""}</div>
        <button type="button" className="pos-secondary-button" disabled={busy} onClick={async () => { setBusy(true); await load(true); setBusy(false); }}>Try again now</button>
      </div>
    );
  }
  return (
    <div className="etims-block" style={{ borderTop: "1px dashed #999", marginTop: 10, paddingTop: 8, fontSize: 12, display: "grid", gap: 2 }}>
      {copy && <div style={{ textAlign: "center", fontWeight: 700, letterSpacing: 4, fontSize: 18 }}>COPY</div>}
      {st.taxpayerName && <div>Seller: {st.taxpayerName} · PIN {st.tin}</div>}
      <div>SCU ID: {sale.sdcId ?? "-"}</div>
      <div>Receipt No: {sale.rcptNo ?? "-"} / {sale.totalRcptNo ?? "-"} (Invoice {sale.invoiceNo})</div>
      {sale.sdcDateTime && <div>Signed: {new Date(sale.sdcDateTime).toLocaleString("en-KE", { timeZone: "Africa/Nairobi" })}</div>}
      <div>Internal data: {sale.internalData}</div>
      <div>Receipt signature: {sale.receiptSignature}</div>
      {qr && <img src={qr} alt="KRA receipt QR code" width={120} height={120} style={{ justifySelf: "center", marginTop: 4 }} />}
      {st.environment === "sandbox" && <div style={{ textAlign: "center", fontWeight: 700 }}>TRAINING / SANDBOX RECEIPT</div>}
    </div>
  );
}
