import { can } from "./permissions";
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api/client";
import RecordPaymentForm from "./RecordPaymentForm";
import Letterhead from "./Letterhead";
import EtimsBlock from "./EtimsBlock";
import { useNotify } from "./useNotify";
import { money } from "./money";

type Sale = {
  id: string;
  receiptNumber: string;
  customerName: string | null;
  saleDate: string;
  createdAt: string;
  subtotal: number | string;
  discount: number | string;
  tax: number | string;
  total: number | string;
  saleDiscount?: string;
  pricesIncludeVat?: boolean;
  amountPaid: number | string;
  balanceDue: number | string;
  paymentStatus: string;
  status: string;
  channel?: string;
  salespersonName?: string | null;
};

type SaleItem = {
  id: string;
  productId: string;
  productName: string;
  sku: string | null;
  unitOfMeasure: string | null;
  quantity: number | string;
  unitPrice: number | string;
  discount: number | string;
  tax: number | string;
  total: number | string;
};

type SalePayment = {
  id: string;
  amount: number | string;
  method: string;
  reference: string | null;
  paymentDate: string;
  notes: string | null;
};

type SaleDetails = Sale & {
  customerPhone: string | null;
  customerEmail: string | null;
  customerTaxPin?: string | null;
  creditNote?: { number: string; date: string | null; reason: string | null } | null;
  notes: string | null;
  items: SaleItem[];
  payments: SalePayment[];
  refunds?: { id: string; amount: number | string; method: string; reference: string | null; reason: string | null; createdAt: string }[];
};

const CHANNELS: Record<string, string> = { walk_in: "Walk-in", online: "Online", phone: "Phone order", delivery: "Delivery", other: "Other" };
const channelText = (c?: string) => CHANNELS[c ?? "walk_in"] ?? c ?? "Walk-in";

const dateText = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleString("en-KE", {
        dateStyle: "medium",
        timeStyle: "short",
      });
};

const paymentMethodText = (value: string) => {
  const method = value.trim().replace(/[_-]+/g, " ");
  return method ? method.replace(/\b\w/g, (letter) => letter.toUpperCase()) : "Unknown";
};

export default function SalesWorkspace() {
  const [sales, setSales] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useNotify(error, undefined);
  const [search, setSearch] = useState("");
  const [selectedSale, setSelectedSale] = useState<SaleDetails | null>(null);
  const [kra, setKra] = useState({ needed: false, signed: false });
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState("");
  const [adjust, setAdjust] = useState<null | "edit" | "void">(null);
  const [adjustBusy, setAdjustBusy] = useState(false);
  const [adjustError, setAdjustError] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [voidForm, setVoidForm] = useState({ reason: "", method: "cash", reference: "" });

  const loadSales = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const token = sessionStorage.getItem("pos_token");
      const businessId = sessionStorage.getItem("pos_business_id");

      if (!token || !businessId) {
        throw new Error("Your session or selected business is missing. Please sign in again.");
      }

      const response = await apiRequest<Sale[]>("/sales", { token, businessId });
      setSales(Array.isArray(response.data) ? response.data : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load sales.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSales();
  }, [loadSales]);

  const openSale = useCallback(async (sale: Sale) => {
    setSelectedSale(null);
    setAdjust(null);
    setDetailsError("");
    setDetailsLoading(true);

    try {
      const token = sessionStorage.getItem("pos_token");
      const businessId = sessionStorage.getItem("pos_business_id");

      if (!token || !businessId) {
        throw new Error("Your session or selected business is missing. Please sign in again.");
      }

      const response = await apiRequest<SaleDetails>(
        `/sales/${encodeURIComponent(sale.id)}`,
        { token, businessId }
      );

      if (!response.data) {
        throw new Error("The server did not return sale details.");
      }

      setSelectedSale(response.data);
    } catch (err) {
      setDetailsError(err instanceof Error ? err.message : "Could not load sale details.");
    } finally {
      setDetailsLoading(false);
    }
  }, []);

  function startAdjust(kind: "edit" | "void") {
    if (!selectedSale) return;
    setAdjustError("");
    setQuantities(Object.fromEntries(selectedSale.items.map((item) => [item.id, String(Number(item.quantity))])));
    setVoidForm({ reason: "", method: "cash", reference: "" });
    setAdjust(kind);
  }

  async function submitAdjust() {
    if (!selectedSale || !adjust) return;
    const token = sessionStorage.getItem("pos_token") ?? "";
    const businessId = sessionStorage.getItem("pos_business_id") ?? "";
    setAdjustBusy(true);
    setAdjustError("");
    try {
      if (adjust === "void") {
        await apiRequest(`/sales/${encodeURIComponent(selectedSale.id)}/void`, {
          method: "POST", token, businessId,
          body: {
            reason: voidForm.reason,
            ...(Number(selectedSale.amountPaid) > 0 && { refundMethod: voidForm.method, refundReference: voidForm.reference }),
          },
        });
      } else {
        const lines = selectedSale.items
          .map((item) => ({ item, quantity: Number(quantities[item.id]) }))
          .filter((line) => line.quantity > 0);
        const allDiscounts = selectedSale.items.reduce((sum, i) => sum + Number(i.discount || 0), 0);
        const allTax = selectedSale.items.reduce((sum, i) => sum + Number(i.tax || 0), 0);
        // Sale-level discount/tax = whatever the header holds beyond the lines.
        // The server works out the entered sale-level discount (VAT-inclusive sales store a VAT-free header discount).
        const saleDiscount = selectedSale.saleDiscount !== undefined
          ? Number(selectedSale.saleDiscount)
          : Math.max(0, Math.round((Number(selectedSale.discount) - allDiscounts) * 100) / 100);
        const saleTax = Math.max(0, Math.round((Number(selectedSale.tax) - allTax) * 100) / 100);
        await apiRequest(`/sales/${encodeURIComponent(selectedSale.id)}`, {
          method: "PUT", token, businessId,
          body: {
            discount: saleDiscount,
            tax: saleTax,
            items: lines.map((l) => ({
              productId: l.item.productId,
              quantity: l.quantity,
              unitPrice: Number(l.item.unitPrice),
              discount: Number(l.item.discount || 0),
              tax: Number(l.item.tax || 0),
            })),
          },
        });
      }
      setAdjust(null);
      setSelectedSale(null);
      await loadSales();
    } catch (err) {
      setAdjustError(err instanceof Error ? err.message : "Could not save the change.");
    } finally {
      setAdjustBusy(false);
    }
  }

  const filteredSales = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return sales;

    return sales.filter((sale) =>
      `${sale.receiptNumber} ${sale.customerName || "Walk-in customer"} ${channelText(sale.channel)} ${sale.paymentStatus} ${sale.status}`
        .toLowerCase()
        .includes(term)
    );
  }, [sales, search]);

  const totals = useMemo(
    () =>
      sales.filter((sale) => sale.status !== "voided").reduce(
        (result, sale) => ({
          revenue: result.revenue + (Number(sale.total) || 0),
          collected: result.collected + (Number(sale.amountPaid) || 0),
          outstanding: result.outstanding + (Number(sale.balanceDue) || 0),
        }),
        { revenue: 0, collected: 0, outstanding: 0 }
      ),
    [sales]
  );


  return (
    <section className="sales-workspace">
      <div className="sales-workspace-toolbar">
        <div>
          <p>Review transactions, payment records, and customer receipts.</p>
        </div>
        <button
          type="button"
          className="sales-refresh-button"
          onClick={() => void loadSales()}
          disabled={loading}
        >
          {loading ? "Refreshing..." : "Refresh sales"}
        </button>
      </div>

      <div className="sales-summary-grid">
        <article className="sales-summary-card">
          <span>Total sales value</span>
          <strong>{money(totals.revenue)}</strong>
          <small>{sales.filter((sale) => sale.status !== "voided").length} recorded transactions</small>
        </article>
        <article className="sales-summary-card">
          <span>Amount collected</span>
          <strong>{money(totals.collected)}</strong>
          <small>Payments recorded against sales</small>
        </article>
        <article className="sales-summary-card">
          <span>Outstanding balance</span>
          <strong>{money(totals.outstanding)}</strong>
          <small>Amount still due from customers</small>
        </article>
      </div>

      <section className="panel sales-history-panel">
        <div className="sales-history-heading">
          <div>
            <h2>Sales history</h2>
            <p>Select a receipt to view the full transaction.</p>
          </div>
          <input
            className="sales-history-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search receipt, customer, status..."
            aria-label="Search sales"
          />
        </div>


        <div className="table-wrap">
          <table className="sales-history-table">
            <thead>
              <tr>
                <th>Receipt</th>
                <th>Customer</th>
                <th>Type</th>
                <th>Date</th>
                <th>Total</th>
                <th>Paid</th>
                <th>Balance</th>
                <th>Payment status</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={8} className="sales-empty-cell">Loading sales...</td>
                </tr>
              ) : filteredSales.length === 0 ? (
                <tr>
                  <td colSpan={8} className="sales-empty-cell">
                    {error ? "Sales could not be loaded." : search ? "No sales match your search." : "No sales have been recorded yet."}
                  </td>
                </tr>
              ) : (
                filteredSales.map((sale) => {
                  const status = (sale.paymentStatus || "unknown").toLowerCase();
                  const statusClass = status === "paid"
                    ? "sales-status-paid"
                    : status === "partial" || status === "partially_paid"
                      ? "sales-status-partial"
                      : status === "unpaid" || status === "pending"
                        ? "sales-status-unpaid"
                        : "sales-status-unknown";

                  return (
                    <tr key={sale.id}>
                      <td>
                        <button
                          type="button"
                          className="sales-receipt-link"
                          onClick={() => void openSale(sale)}
                        >
                          {sale.receiptNumber || `Sale ${sale.id.slice(0, 8).toUpperCase()}`}
                        </button>
                      </td>
                      <td>{sale.customerName || "Walk-in customer"}</td>
                      <td>{channelText(sale.channel)}</td>
                      <td>{dateText(sale.saleDate || sale.createdAt)}</td>
                      <td>{money(sale.total)}</td>
                      <td>{money(sale.amountPaid)}</td>
                      <td className="sales-balance-due">{money(sale.balanceDue)}</td>
                      <td>
                        <span className={`sales-status-pill ${statusClass}`}>
                          {paymentMethodText(status)}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="sales-view-button"
                          onClick={() => void openSale(sale)}
                        >
                          View receipt
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {detailsLoading && (
        <div className="sale-detail-overlay" role="dialog" aria-modal="true" aria-label="Loading sale details">
          <div className="sale-detail-loading">
            <span className="sale-loading-spinner" />
            <p>Loading receipt and payment details...</p>
          </div>
        </div>
      )}

      {detailsError && !detailsLoading && (
        <div className="sale-detail-overlay" role="dialog" aria-modal="true" aria-label="Sale details error">
          <div className="sale-detail-loading">
            <h2>Could not open sale</h2>
            <p>{detailsError}</p>
            <button type="button" className="sales-view-button" onClick={() => setDetailsError("")}>
              Close
            </button>
          </div>
        </div>
      )}

      {selectedSale && !detailsLoading && (
        <div
          className="sale-detail-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={`Receipt ${selectedSale.receiptNumber}`}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSelectedSale(null);
          }}
        >
          <section className="sale-detail-modal">
            <div className="sale-detail-actions">
              <div>
                <h2>Sale details</h2>
                <p>Review the transaction or print a customer receipt.</p>
              </div>
              <div className="sale-detail-action-buttons">
                <button type="button" className="sales-view-button" disabled={kra.needed && !kra.signed} title={kra.needed && !kra.signed ? "KRA has not signed this receipt yet" : undefined} onClick={() => window.print()}>
                  Print receipt
                </button>
                <button
                  type="button"
                  className="sale-detail-close"
                  onClick={() => setSelectedSale(null)}
                  aria-label="Close sale details"
                >
                  Close
                </button>
              </div>
            </div>

            {selectedSale.status === "voided" && (
              <p className="customer-notice" role="status">
                This sale was voided.
                {selectedSale.refunds?.length ? ` Refunded ${money(selectedSale.refunds.reduce((t, r) => t + Number(r.amount), 0))} via ${paymentMethodText(selectedSale.refunds[0].method)}.` : ""}
                {selectedSale.refunds?.[0]?.reason ? ` Reason: ${selectedSale.refunds[0].reason}` : ""}
              </p>
            )}

            {selectedSale.status === "completed" && !adjust && (
              <div className="sale-detail-action-buttons" style={{ margin: "8px 0" }}>
                {can("sales.edit") && <button type="button" className="sales-view-button" onClick={() => startAdjust("edit")}>Edit quantities</button>}
                {can("sales.void") && <button type="button" className="sales-view-button" onClick={() => startAdjust("void")}>Void sale</button>}
              </div>
            )}

            {adjust && (
              <div className="customer-notice" style={{ display: "grid", gap: 10 }}>
                {adjustError && <p role="alert"><strong>{adjustError}</strong></p>}
                {adjust === "edit" ? (
                  <>
                    <p>Change quantities (set 0 to remove a line). Stock and the customer balance are adjusted for you; payments already recorded are kept.</p>
                    {selectedSale.items.map((item) => (
                      <label key={item.id} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <span style={{ flex: 1 }}>{item.productName} @ {money(item.unitPrice)}</span>
                        <input inputMode="decimal" style={{ width: 90 }} value={quantities[item.id] ?? ""} onChange={(e) => setQuantities({ ...quantities, [item.id]: e.target.value })} />
                      </label>
                    ))}
                  </>
                ) : (
                  <>
                    <p>Voiding returns the stock and clears what the customer owes.{Number(selectedSale.amountPaid) > 0 ? ` ${money(selectedSale.amountPaid)} was paid, so the full amount is recorded as refunded.` : ""}</p>
                    <label>Reason (required)<input style={{ display: "block", width: "100%" }} value={voidForm.reason} maxLength={500} onChange={(e) => setVoidForm({ ...voidForm, reason: e.target.value })} /></label>
                    {Number(selectedSale.amountPaid) > 0 && (
                      <>
                        <label>Refund method
                          <select style={{ display: "block" }} value={voidForm.method} onChange={(e) => setVoidForm({ ...voidForm, method: e.target.value })}>
                            <option value="cash">Cash</option><option value="mpesa">M-Pesa</option><option value="bank">Bank</option><option value="card">Card</option>
                          </select>
                        </label>
                        <label>Reference (optional)<input style={{ display: "block", width: "100%" }} value={voidForm.reference} onChange={(e) => setVoidForm({ ...voidForm, reference: e.target.value })} /></label>
                      </>
                    )}
                  </>
                )}
                <div className="sale-detail-action-buttons">
                  <button type="button" className="sales-view-button" disabled={adjustBusy} onClick={() => void submitAdjust()}>
                    {adjustBusy ? "Saving..." : adjust === "edit" ? "Save changes" : "Confirm void"}
                  </button>
                  <button type="button" className="sale-detail-close" onClick={() => setAdjust(null)}>Cancel</button>
                </div>
              </div>
            )}

            <div className="sale-receipt-print-area thermal-ok">
              <header className="sale-receipt-header">
                <Letterhead />
                <h1>{selectedSale.creditNote ? "CREDIT NOTE" : "SALES RECEIPT"}</h1>
                {selectedSale.creditNote && (
                  <>
                    <p className="sale-receipt-number">{selectedSale.creditNote.number}</p>
                    <p>{selectedSale.creditNote.date ? dateText(selectedSale.creditNote.date) : ""}</p>
                    <p>Cancels receipt {selectedSale.receiptNumber}{selectedSale.creditNote.reason ? `. Reason: ${selectedSale.creditNote.reason}` : ""}</p>
                  </>
                )}
                <p className="sale-receipt-number">
                  {selectedSale.creditNote ? "Original receipt: " : ""}{selectedSale.receiptNumber || `Sale #${selectedSale.id}`}
                </p>
                <p>{dateText(selectedSale.saleDate || selectedSale.createdAt)}</p>
              </header>

              <div className="sale-receipt-customer">
                <div>
                  <span>Customer</span>
                  <strong>{selectedSale.customerName || "Walk-in customer"}</strong>
                </div>
                {selectedSale.customerTaxPin && (
                  <div>
                    <span>Customer KRA PIN</span>
                    <strong>{selectedSale.customerTaxPin}</strong>
                  </div>
                )}
                {selectedSale.customerPhone && (
                  <div>
                    <span>Phone</span>
                    <strong>{selectedSale.customerPhone}</strong>
                  </div>
                )}
                {selectedSale.customerEmail && (
                  <div>
                    <span>Email</span>
                    <strong>{selectedSale.customerEmail}</strong>
                  </div>
                )}
                {(selectedSale as Sale).salespersonName && (
                  <div>
                    <span>Served by</span>
                    <strong>{(selectedSale as Sale).salespersonName}</strong>
                  </div>
                )}
              </div>

              <h3 className="sale-section-title">Items purchased</h3>
              <div className="table-wrap">
                <table className="sale-items-table">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th>Qty</th>
                      <th>Unit price</th>
                      <th>Discount</th>
                      <th>Tax</th>
                      <th>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedSale.items?.length ? (
                      selectedSale.items.map((item) => (
                        <tr key={item.id}>
                          <td>
                            <strong>{item.productName}</strong>
                            {item.sku && <small className="sale-item-sku">SKU: {item.sku}</small>}
                          </td>
                          <td>{Number(item.quantity) || 0}{item.unitOfMeasure ? ` ${item.unitOfMeasure}` : ""}</td>
                          <td>{money(item.unitPrice)}</td>
                          <td>{money(item.discount)}</td>
                          <td>{money(item.tax)}</td>
                          <td>{money(item.total)}</td>
                        </tr>
                      ))
                    ) : (
                      <tr><td colSpan={6}>No item details are available for this sale.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="sale-receipt-totals">
                <div><span>Subtotal</span><strong>{money(selectedSale.subtotal)}</strong></div>
                <div><span>Discount</span><strong>{money(selectedSale.discount)}</strong></div>
                <div><span>{selectedSale.pricesIncludeVat ? "VAT (included in total)" : "Tax"}</span><strong>{money(selectedSale.tax)}</strong></div>
                <div className="sale-receipt-grand-total"><span>Total</span><strong>{money(selectedSale.total)}</strong></div>
                <div><span>Amount paid</span><strong>{money(selectedSale.amountPaid)}</strong></div>
                <div className="sale-receipt-balance"><span>Balance due</span><strong>{money(selectedSale.balanceDue)}</strong></div>
              </div>

              <div className="sale-payment-section">
                <h3 className="sale-section-title">Payment history</h3>
                {selectedSale.payments?.length ? (
                  <div className="table-wrap">
                    <table className="sale-items-table sale-payments-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Method</th>
                          <th>Reference</th>
                          <th>Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedSale.payments.map((payment) => (
                          <tr key={payment.id}>
                            <td>{dateText(payment.paymentDate)}</td>
                            <td>{paymentMethodText(payment.method)}</td>
                            <td>{payment.reference || "—"}</td>
                            <td>{money(payment.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="sale-no-payments">
                    No payment transactions are recorded for this sale.
                  </p>
                )}
                {selectedSale.status === "completed" && Number(selectedSale.balanceDue) > 0 && can("payments.create") && (
                  <RecordPaymentForm
                    key={`${selectedSale.id}-${selectedSale.amountPaid}`}
                    saleId={selectedSale.id}
                    balanceDue={Number(selectedSale.balanceDue)}
                    onRecorded={() => { void openSale(selectedSale); void loadSales(); }}
                  />
                )}
              </div>

              {selectedSale.notes && (
                <div className="sale-receipt-notes">
                  <strong>Notes:</strong> {selectedSale.notes}
                </div>
              )}

              <EtimsBlock saleId={selectedSale.id} copy onState={setKra} />
              <footer className="sale-receipt-footer">
                <p>Thank you for your business.</p>
                <small>Keep this receipt for your records.</small>
              </footer>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
