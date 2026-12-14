import { MessageCircle, Printer, X } from "lucide-react";
import { useState } from "react";
import EtimsBlock from "./EtimsBlock";
import Letterhead from "./Letterhead";
import { money } from "./money";
import { whatsappNumber } from "./CreditWorkspace";

export type ReceiptData = {
  /** null while the sale is still being saved in the background. */
  receiptNumber: string | null;
  /** The sale's id once the server has it; lets the receipt show KRA's signature. */
  saleId?: string | null;
  date: string | Date;
  customerName: string | null;
  customerPhone?: string | null;
  customerTaxPin?: string | null;
  servedBy: string | null;
  items: { name: string; sku?: string | null; quantity: number; unit?: string; unitPrice: number; total: number }[];
  subtotal: number;
  discount: number;
  tax: number;
  pricesIncludeVat?: boolean;
  total: number;
  amountPaid: number;
  balanceDue: number;
  paymentMethod?: string;
  paymentReference?: string | null;
  /** Pharmacy: the part of the total SHA pays, and the patient's member number (printed masked). */
  shaCover?: number;
  shaMemberNo?: string | null;
  notes?: string | null;
  /** Loyalty points for this sale; filled in when the server confirms it. */
  loyalty?: { earned: number; redeemed: number; balance: number } | null;
};

const methodText = (m?: string) => (m ? m.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "");

/** A sales receipt that can be viewed and printed right after a sale. It uses the same print styles as the Sales screen. */
export default function ReceiptModal({ receipt, onClose }: { receipt: ReceiptData; onClose: () => void }) {
  const when = new Date(receipt.date);
  const [kra, setKra] = useState({ needed: false, signed: false });
  const blocked = kra.needed && !kra.signed;
  const paidInFull = receipt.balanceDue <= 0 && receipt.amountPaid > 0;
  /** A plain-text copy of the receipt for WhatsApp. It opens the chat with the customer if their number is known, otherwise the contact picker. */
  const shareLink = () => {
    const biz = sessionStorage.getItem("pos_business_name") || "Receipt";
    const lines = [
      `*${biz}*`,
      `Receipt ${receipt.receiptNumber ?? ""}`.trim(),
      Number.isNaN(when.getTime()) ? "" : when.toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" }),
      "",
      ...receipt.items.map((i) => `${i.quantity}${i.unit ? ` ${i.unit}` : ""} x ${i.name}  ${money(i.total)}`),
      "",
      `*Total ${money(receipt.total)}*`,
      receipt.paymentMethod ? `Paid by ${methodText(receipt.paymentMethod)}${receipt.paymentReference ? ` (${receipt.paymentReference})` : ""}` : "",
      receipt.balanceDue > 0 ? `Balance due ${money(receipt.balanceDue)}` : "",
      "",
      "Thank you for your business.",
    ].filter((l, i, a) => l !== "" || (a[i - 1] ?? "x") !== "");
    const n = whatsappNumber(receipt.customerPhone ?? null);
    return `https://wa.me/${n}?text=${encodeURIComponent(lines.join("\n"))}`;
  };
  return (
    <div className="sale-detail-overlay" role="dialog" aria-modal="true" aria-label="Sales receipt">
      <div className="sale-detail-dialog" style={{ maxWidth: 560 }}>
        <div className="sale-detail-toolbar no-print">
          <div><h2>Receipt</h2><p>View it, or print a copy for the customer.</p></div>
          <div className="sale-detail-action-buttons">
            <button type="button" className="sales-view-button" disabled={blocked} title={blocked ? "KRA has not signed this receipt yet" : undefined} onClick={() => window.print()}><Printer size={15} style={{ verticalAlign: -2, marginRight: 6 }} />Print receipt</button>
            {receipt.receiptNumber && <a className="sales-view-button receipt-wa" href={shareLink()} target="_blank" rel="noreferrer"><MessageCircle size={15} style={{ verticalAlign: -2, marginRight: 6 }} />WhatsApp</a>}
            <button type="button" className="sale-detail-close" onClick={onClose}><X size={15} style={{ verticalAlign: -2, marginRight: 4 }} />Close</button>
          </div>
        </div>
        <div className="sale-receipt-print-area thermal-ok">
          <header className="sale-receipt-header">
            <Letterhead />
            <h1>SALES RECEIPT</h1>
            <p className="sale-receipt-number">{receipt.receiptNumber ?? "Saving… number appears when saved"}</p>
            {/take[- ]?away/i.test(receipt.notes ?? "") && <p className="sale-receipt-takeaway">TAKEAWAY · PACKED TO GO</p>}
            <p>{Number.isNaN(when.getTime()) ? "" : when.toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" })}</p>
          </header>
          <div className="sale-receipt-customer">
            <div><span>Customer</span><strong>{receipt.customerName || "Walk-in customer"}</strong></div>
            {receipt.customerTaxPin && <div><span>Customer KRA PIN</span><strong>{receipt.customerTaxPin}</strong></div>}
            {receipt.customerPhone && <div><span>Phone</span><strong>{receipt.customerPhone}</strong></div>}
            {receipt.servedBy && <div><span>Served by</span><strong>{receipt.servedBy}</strong></div>}
          </div>
          <h3 className="sale-section-title">Items purchased</h3>
          <div className="receipt-items-scroll">
            <table className="receipt-items-table" style={{ minWidth: 0, width: "100%" }}>
              <thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead>
              <tbody>
                {receipt.items.map((item, i) => (
                  <tr key={i}>
                    <td><strong>{item.name}</strong>{item.sku && <small className="sale-item-sku">SKU: {item.sku}</small>}</td>
                    <td>{item.quantity}{item.unit ? ` ${item.unit}` : ""}</td>
                    <td>{money(item.unitPrice)}</td>
                    <td>{money(item.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="sale-receipt-totals">
            <div><span>Subtotal</span><strong>{money(receipt.subtotal)}</strong></div>
            {receipt.discount > 0 && <div><span>Discount</span><strong>{money(receipt.discount)}</strong></div>}
            {receipt.tax > 0 && <div><span>{receipt.pricesIncludeVat ? "VAT (included in total)" : "Tax"}</span><strong>{money(receipt.tax)}</strong></div>}
            <div className="sale-receipt-grand-total"><span>Total</span><strong>{money(receipt.total)}</strong></div>
            {paidInFull && <div className="sale-receipt-paid"><span>PAID IN FULL</span></div>}
            {receipt.shaCover && receipt.shaCover > 0 ? (
              <>
                <div><span>Covered by SHA{receipt.shaMemberNo ? ` (no. ending ${receipt.shaMemberNo.slice(-4)})` : ""}</span><strong>{money(receipt.shaCover)}</strong></div>
                <div><span>Paid by patient{receipt.paymentMethod && receipt.amountPaid - receipt.shaCover > 0 ? ` (${methodText(receipt.paymentMethod)})` : ""}</span><strong>{money(receipt.amountPaid - receipt.shaCover)}</strong></div>
              </>
            ) : (
              <div><span>Amount paid{receipt.paymentMethod ? ` (${methodText(receipt.paymentMethod)})` : ""}</span><strong>{money(receipt.amountPaid)}</strong></div>
            )}
            {receipt.paymentReference && <div><span>Reference</span><strong>{receipt.paymentReference}</strong></div>}
            {receipt.loyalty && (receipt.loyalty.earned > 0 || receipt.loyalty.redeemed > 0) && (
              <div className="sale-receipt-balance"><span>Loyalty points</span><strong>{receipt.loyalty.redeemed > 0 ? `used ${receipt.loyalty.redeemed}, ` : ""}earned {receipt.loyalty.earned}, balance {receipt.loyalty.balance}</strong></div>
            )}
            {receipt.balanceDue > 0 && <div className="sale-receipt-balance"><span>Balance due</span><strong>{money(receipt.balanceDue)}</strong></div>}
          </div>
          {receipt.notes && <div className="sale-receipt-notes"><strong>Notes:</strong> {receipt.notes}</div>}
          <EtimsBlock saleId={receipt.saleId} onState={setKra} />
          <footer className="sale-receipt-footer"><p>Thank you for your business.</p><small>Keep this receipt for your records.</small></footer>
        </div>
      </div>
    </div>
  );
}
