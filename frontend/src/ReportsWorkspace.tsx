import EtimsReports from "./EtimsReports";
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "./api/client";
import VatReportPanel from "./VatReportPanel";
import InsightsPanel from "./InsightsPanel";
import { can } from "./permissions";
import { useNotify } from "./useNotify";
import { money } from "./money";

type Sale = {
  id: string;
  receiptNumber: string;
  customerName: string | null;
  saleDate: string;
  createdAt: string;
  total: number | string;
  amountPaid: number | string;
  balanceDue: number | string;
  paymentStatus: string;
  status: string;
};

type Purchase = {
  id: string;
  supplierName: string;
  invoiceNumber: string | null;
  purchaseDate: string;
  total: number | string;
  amountPaid: number | string;
  balanceDue: number | string;
  status: string;
};

type Expense = {
  id: string;
  category: string;
  description: string | null;
  amount: number | string;
  expenseDate: string;
  paymentMethod: string | null;
  reference: string | null;
};

type ReportsData = {
  period: {
    startDate: string;
    endDateExclusive: string;
    grouping: "daily" | "monthly";
  };
  records?: { limit: number; truncated: boolean; sales: Sale[]; purchases: Purchase[]; expenses: Expense[] };
  summary: {
    totalSales: number;
    salesTax: number;
    netSales: number;
    totalPayments: number;
    refundsIssued?: number;
    supplierPaymentsMade?: number;
    costOfGoodsSold: number;
    grossProfit: number;
    totalExpenses: number;
    netProfit: number;
    totalPurchases: number;
    purchasePayments: number;
    outstandingSales: number;
    outstandingPurchases: number;
    salesCount: number;
    purchaseCount: number;
    paymentCount: number;
    expenseCount: number;
  };
  trends: {
    date: string;
    revenue: number;
    expenses: number;
  }[];
  bestSellingProducts: {
    productId: string;
    productName: string;
    sku: string | null;
    quantitySold: number;
    grossSales: number;
    costOfGoodsSold: number;
    grossProfit: number;
  }[];
  salesByCategory: {
    categoryId: string | null;
    categoryName: string;
    netSales: number;
    costOfGoodsSold: number;
    grossProfit: number;
  }[];
  debts?: {
    totalOutstanding: number;
    aging: { days0to30: number; days31to60: number; days61plus: number };
    customers: { customerId: string | null; customerName: string; unpaidSales: number; owed: number; oldestSaleDate: string }[];
    newDebtInPeriod: number;
    collectedInPeriod: number;
    collectionPayments: number;
  };
  salesByChannel?: { channel: string; salesCount: number; netSales: number }[];
  paymentMethods: {
    method: string;
    amount: number;
    transactions: number;
  }[];
  purchaseBreakdown: {
    supplierId: string;
    supplierName: string;
    purchaseValue: number;
    amountPaid: number;
  }[];
  expenseBreakdown: {
    category: string;
    amount: number;
    transactions: number;
  }[];
};

const localDate = (date: Date) => {
  const adjusted = new Date(date);
  adjusted.setMinutes(adjusted.getMinutes() - adjusted.getTimezoneOffset());
  return adjusted.toISOString().slice(0, 10);
};


const amount = (value: number | string) => Number(value) || 0;

const dateLabel = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleDateString("en-KE", { dateStyle: "medium" });
};

const csvValue = (value: unknown) =>
  `"${String(value ?? "").replace(/"/g, '""')}"`;

const sectionStyle = {
  display: "grid",
  gap: 14,
} as const;

const metricGridStyle = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
  gap: 14,
} as const;

function SectionHeading({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="panel-heading">
      <div>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
    </div>
  );
}

function Metric({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail?: string;
}) {
  return (
    <div>
      <span className="supplier-summary-label">{label}</span>
      <strong style={{ display: "block", fontSize: 22, marginTop: 6 }}>
        {value}
      </strong>
      {detail && (
        <small style={{ display: "block", marginTop: 4 }}>{detail}</small>
      )}
    </div>
  );
}

export default function ReportsWorkspace() {
  const now = new Date();

  const [startDate, setStartDate] = useState(
    localDate(new Date(now.getFullYear(), now.getMonth(), 1))
  );
  const [endDate, setEndDate] = useState(localDate(now));
  const [branchFilter, setBranchFilter] = useState("");
  const [branchOptions, setBranchOptions] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    const token = sessionStorage.getItem("pos_token") ?? "";
    const businessId = sessionStorage.getItem("pos_business_id") ?? "";
    if (!can("branches.all")) return;
    apiRequest<{ id: string; name: string }[]>("/branches", { token, businessId })
      .then((r) => setBranchOptions(r.data ?? []))
      .catch(() => setBranchOptions([]));
  }, []);

  const [sales, setSales] = useState<Sale[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [analytics, setAnalytics] = useState<ReportsData | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useNotify(error, undefined);

  const businessName =
    sessionStorage.getItem("pos_business_name") || "Business";

  const loadReports = useCallback(async () => {
    const token = sessionStorage.getItem("pos_token");
    const businessId = sessionStorage.getItem("pos_business_id");

    if (!token || !businessId) {
      setError("Your session or selected business is missing. Please sign in again.");
      setLoading(false);
      return;
    }

    if (!startDate || !endDate || startDate > endDate) {
      setError("Please select a valid reporting date range.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");

    try {
      const reportPath =
        `/reports?startDate=${encodeURIComponent(startDate)}` +
        `&endDate=${encodeURIComponent(endDate)}` +
        (branchFilter ? `&branchId=${encodeURIComponent(branchFilter)}` : "");

      const reportsResponse = await apiRequest<ReportsData>(reportPath, { token, businessId });

      if (!reportsResponse.data) {
        throw new Error("The Reports API returned no analytics data.");
      }

      setAnalytics(reportsResponse.data);
      setSales(reportsResponse.data.records?.sales ?? []);
      setPurchases(reportsResponse.data.records?.purchases ?? []);
      setExpenses(reportsResponse.data.records?.expenses ?? []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load business reports."
      );
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, branchFilter]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  // The server already limits these to the period and drops voided records.
  const reportSales = sales;
  const reportPurchases = purchases;
  const reportExpenses = expenses;

  const summary = analytics?.summary;

  const totals = useMemo(() => {
    const salesRevenue = summary?.totalSales ?? 0;
    const salesCollected = summary?.totalPayments ?? 0;
    const salesOutstanding = summary?.outstandingSales ?? 0;
    const purchaseValue = summary?.totalPurchases ?? 0;
    const purchasePaid = summary?.purchasePayments ?? 0;
    const refundsIssued = summary?.refundsIssued ?? 0;
    const supplierPaymentsMade = summary?.supplierPaymentsMade ?? 0;
    const purchaseOutstanding = summary?.outstandingPurchases ?? 0;
    const expenseTotal = summary?.totalExpenses ?? 0;

    return {
      salesRevenue,
      salesCollected,
      salesOutstanding,
      purchaseValue,
      purchasePaid,
      purchaseOutstanding,
      expenseTotal,
      refundsIssued,
      supplierPaymentsMade,
      // Money actually moved in the period: in, less refunds, supplier payments and expenses out.
      cashMovement: salesCollected - refundsIssued - supplierPaymentsMade - expenseTotal,
    };
  }, [summary]);

  const trendMaximum = Math.max(
    1,
    ...(analytics?.trends.flatMap((item) => [
      item.revenue,
      item.expenses,
    ]) ?? [])
  );

  const paymentMaximum = Math.max(
    1,
    ...(analytics?.paymentMethods.map((item) => item.amount) ?? [])
  );

  const productMaximum = Math.max(
    1,
    ...(analytics?.bestSellingProducts.map((item) => item.quantitySold) ?? [])
  );

  function setPeriod(period: string) {
    const end = new Date();
    let start = new Date(end);

    if (period === "today") {
      start = new Date(end.getFullYear(), end.getMonth(), end.getDate());
    } else if (period === "yesterday") {
      end.setDate(end.getDate() - 1);
      start = new Date(end.getFullYear(), end.getMonth(), end.getDate());
    } else if (period === "week") {
      start.setDate(end.getDate() - 6);
    } else if (period === "month") {
      start = new Date(end.getFullYear(), end.getMonth(), 1);
    } else if (period === "year") {
      start = new Date(end.getFullYear(), 0, 1);
    }

    setStartDate(localDate(start));
    setEndDate(localDate(end));
  }

  const [textOpen, setTextOpen] = useState(false);
  const [lowStock, setLowStock] = useState<{ name: string; unitOfMeasure: string; stockQuantity: number; minimumStock: number }[]>([]);
  useEffect(() => {
    if (!textOpen) return;
    const token = sessionStorage.getItem("pos_token") ?? "";
    const businessId = sessionStorage.getItem("pos_business_id") ?? "";
    apiRequest<{ stock: { lowStock: typeof lowStock } | null }>("/dashboard", { token, businessId })
      .then((r) => setLowStock(r.data?.stock?.lowStock ?? []))
      .catch(() => setLowStock([]));
  }, [textOpen]);
  const [copied, setCopied] = useState(false);

  // Short plain-text summary of the chosen period, for pasting into WhatsApp (headings use WhatsApp's *bold*).
  const [waPhone, setWaPhone] = useState(() => { try { return localStorage.getItem("pos_report_whatsapp") ?? ""; } catch { return ""; } });
  const [waError, setWaError] = useState("");
  const summaryText = (() => {
    if (!analytics) return "";
    const a = analytics;
    const businessName = sessionStorage.getItem("pos_business_name") || "Sales summary";
    const when = startDate === endDate ? dateLabel(startDate) : `${dateLabel(startDate)} to ${dateLabel(endDate)}`;
    const lines = [`*${businessName} - sales report*`, when, ""];
    lines.push(`*Sales:* ${money(a.summary.totalSales)} (${a.summary.salesCount} sale${a.summary.salesCount === 1 ? "" : "s"})`);
    if (a.paymentMethods.length) {
      lines.push("", "*Money received*");
      for (const m of a.paymentMethods) lines.push(`- ${m.method.charAt(0).toUpperCase()}${m.method.slice(1)}: ${money(m.amount)}`);
    }
    lines.push("", "*Profit*", `- Gross profit: ${money(a.summary.grossProfit)}`);
    if (a.summary.totalExpenses > 0) lines.push(`- Expenses: ${money(a.summary.totalExpenses)}`);
    lines.push(`- Net profit: ${money(a.summary.netProfit)}`);
    if (a.debts && (a.debts.collectedInPeriod > 0 || a.debts.newDebtInPeriod > 0)) {
      lines.push("", "*Credit*");
      if (a.debts.newDebtInPeriod > 0) lines.push(`- Given on credit: ${money(a.debts.newDebtInPeriod)}`);
      if (a.debts.collectedInPeriod > 0) lines.push(`- Debts collected: ${money(a.debts.collectedInPeriod)}`);
    }
    if (a.summary.outstandingSales > 0) lines.push("", `Unpaid by customers (total): ${money(a.summary.outstandingSales)}`);
    const top = a.bestSellingProducts.slice(0, 5);
    if (top.length) {
      lines.push("", "*Top sellers*");
      for (const p of top) lines.push(`- ${p.productName}: ${p.quantitySold.toLocaleString("en-KE", { maximumFractionDigits: 3 })} sold`);
    }
    if (lowStock.length) {
      lines.push("", "*Running low*");
      for (const p of lowStock.slice(0, 8)) lines.push(`- ${p.name}: ${p.stockQuantity.toLocaleString("en-KE", { maximumFractionDigits: 3 })} left`);
      if (lowStock.length > 8) lines.push(`- and ${lowStock.length - 8} more`);
    }
    return lines.join("\n");
  })();

  /** Kenyan numbers: 07xx / 01xx / +254... / 254... all become 254xxxxxxxxx for a wa.me link; null if it does not look like one. */
  function waNumber(raw: string): string | null {
    const d = raw.replace(/[^\d]/g, "");
    const n = d.startsWith("254") ? d : d.startsWith("0") ? `254${d.slice(1)}` : d.length === 9 ? `254${d}` : d;
    return /^254[17]\d{8}$/.test(n) ? n : null;
  }

  function openWhatsApp() {
    const box = document.getElementById("summary-text-box") as HTMLTextAreaElement | null;
    const n = waNumber(waPhone);
    if (!n) { setWaError("Enter a Kenyan number such as 0712 345 678."); return; }
    setWaError("");
    try { localStorage.setItem("pos_report_whatsapp", waPhone); } catch { /* private window: just do not remember it */ }
    window.open(`https://wa.me/${n}?text=${encodeURIComponent(box ? box.value : summaryText)}`, "_blank", "noopener");
  }

  async function copySummary() {
    const box = document.getElementById("summary-text-box") as HTMLTextAreaElement | null;
    try {
      await navigator.clipboard.writeText(box ? box.value : summaryText);
    } catch {
      // Plain-http tills have no clipboard access; select the text and use the older copy command.
      if (box) { box.focus(); box.select(); document.execCommand("copy"); }
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2500);
  }

  function exportCsv() {
    const reportSummary = summary;

    const rows: (string | number)[][] = [
      ["NEXAPOS BUSINESS REPORT"],
      [businessName],
      ["Reporting period", startDate, endDate],
      [],
      ["FINANCIAL SUMMARY"],
      ["Total sales", reportSummary?.totalSales ?? 0],
      ["Sales tax", reportSummary?.salesTax ?? 0],
      ["Net sales", reportSummary?.netSales ?? 0],
      ["Payments collected", reportSummary?.totalPayments ?? 0],
      ["Cost of goods sold", reportSummary?.costOfGoodsSold ?? 0],
      ["Gross profit", reportSummary?.grossProfit ?? 0],
      ["Operating expenses", reportSummary?.totalExpenses ?? 0],
      ["Estimated net profit", reportSummary?.netProfit ?? 0],
      ["Customer outstanding", reportSummary?.outstandingSales ?? 0],
      ["Purchase value", reportSummary?.totalPurchases ?? 0],
      ["Supplier outstanding", reportSummary?.outstandingPurchases ?? 0],
      ["Refunds issued", reportSummary?.refundsIssued ?? 0],
      ["Supplier payments made", reportSummary?.supplierPaymentsMade ?? 0],
      ["Net cash movement", totals.cashMovement],
      [],
      ["SALES"],
      ["Receipt", "Customer", "Date", "Total", "Collected", "Outstanding", "Status"],
      ...reportSales.map((item) => [
        item.receiptNumber,
        item.customerName || "Walk-in customer",
        item.saleDate,
        amount(item.total),
        amount(item.amountPaid),
        amount(item.balanceDue),
        item.status,
      ]),
      [],
      ["PURCHASES"],
      ["Supplier", "Invoice", "Date", "Total", "Paid", "Outstanding", "Status"],
      ...reportPurchases.map((item) => [
        item.supplierName,
        item.invoiceNumber || "",
        item.purchaseDate,
        amount(item.total),
        amount(item.amountPaid),
        amount(item.balanceDue),
        item.status,
      ]),
      [],
      ["EXPENSES"],
      ["Category", "Description", "Date", "Payment method", "Reference", "Amount"],
      ...reportExpenses.map((item) => [
        item.category,
        item.description || "",
        item.expenseDate,
        item.paymentMethod || "",
        item.reference || "",
        amount(item.amount),
      ]),
      [],
      ["BEST-SELLING PRODUCTS"],
      ["Product", "SKU", "Quantity sold", "Sales", "Cost", "Gross profit"],
      ...(analytics?.bestSellingProducts.map((item) => [
        item.productName,
        item.sku || "",
        item.quantitySold,
        item.grossSales,
        item.costOfGoodsSold,
        item.grossProfit,
      ]) ?? []),
      [],
      ["CUSTOMER DEBT (outstanding now)"],
      ["Customer", "Unpaid sales", "Owed", "Oldest sale"],
      ...(analytics?.debts?.customers.map((d) => [d.customerName, d.unpaidSales, d.owed, d.oldestSaleDate.slice(0, 10)]) ?? []),
      ["Total outstanding", "", analytics?.debts?.totalOutstanding ?? 0, ""],
      ["New debt in period", "", analytics?.debts?.newDebtInPeriod ?? 0, ""],
      ["Debt collected in period", "", analytics?.debts?.collectedInPeriod ?? 0, ""],
      [],
      ["SALES BY SALE TYPE"],
      ["Sale type", "Sales", "Net sales"],
      ...(analytics?.salesByChannel?.map((item) => [item.channel, item.salesCount, item.netSales]) ?? []),
      [],
      ["SALES BY CATEGORY"],
      ["Category", "Net sales", "Cost", "Gross profit"],
      ...(analytics?.salesByCategory?.map((item) => [
        item.categoryName,
        item.netSales,
        item.costOfGoodsSold,
        item.grossProfit,
      ]) ?? []),
      [],
      ["PAYMENT METHODS"],
      ["Method", "Amount", "Transactions"],
      ...(analytics?.paymentMethods.map((item) => [
        item.method,
        item.amount,
        item.transactions,
      ]) ?? []),
      [],
      ["PURCHASE BREAKDOWN"],
      ["Supplier", "Purchase value", "Amount paid"],
      ...(analytics?.purchaseBreakdown.map((item) => [
        item.supplierName,
        item.purchaseValue,
        item.amountPaid,
      ]) ?? []),
      [],
      ["EXPENSE BREAKDOWN"],
      ["Category", "Amount", "Transactions"],
      ...(analytics?.expenseBreakdown.map((item) => [
        item.category,
        item.amount,
        item.transactions,
      ]) ?? []),
    ];

    const csv = rows.map((row) => row.map(csvValue).join(",")).join("\r\n");
    const blob = new Blob(["\uFEFF" + csv], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = `nexaPOS-report-${startDate}-to-${endDate}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  const summaryCards = [
    { label: "Sales revenue", value: money(totals.salesRevenue) },
    { label: "Payments collected", value: money(totals.salesCollected) },
    { label: "Customer outstanding", value: money(totals.salesOutstanding) },
    { label: "Purchase value", value: money(totals.purchaseValue) },
    { label: "Supplier outstanding", value: money(totals.purchaseOutstanding) },
    { label: "Refunds issued", value: money(totals.refundsIssued) },
    { label: "Supplier payments made", value: money(totals.supplierPaymentsMade) },
    { label: "Operating expenses", value: money(totals.expenseTotal) },
  ];

  return (
    <section
      className="suppliers-workspace reports-workspace"
      style={{ display: "grid", gap: 20 }}
    >
      <article className="panel" style={{ padding: 24 }}>
        <div className="panel-heading">
          <div>
            <h2>Business reports</h2>
            <p>Financial and operational activity for {businessName}</p>
          </div>
          <button
            type="button"
            className="button-secondary"
            onClick={() => void loadReports()}
            disabled={loading}
          >
            {loading ? "Refreshing..." : "Refresh reports"}
          </button>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 18 }}>
          <button className="button-secondary" type="button" onClick={() => setPeriod("today")}>Today</button>
          <button className="button-secondary" type="button" onClick={() => setPeriod("yesterday")}>Yesterday</button>
          <button className="button-secondary" type="button" onClick={() => setPeriod("week")}>Last 7 days</button>
          <button className="button-secondary" type="button" onClick={() => setPeriod("month")}>This month</button>
          <button className="button-secondary" type="button" onClick={() => setPeriod("year")}>This year</button>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "end", gap: 14 }}>
          <label style={{ display: "grid", gap: 6, fontSize: 12, fontWeight: 600 }}>
            Start date
            <input
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
            />
          </label>
          <label style={{ display: "grid", gap: 6, fontSize: 12, fontWeight: 600 }}>
            End date
            <input
              type="date"
              value={endDate}
              onChange={(event) => setEndDate(event.target.value)}
            />
          </label>
          {branchOptions.length > 1 && (
            <label style={{ display: "grid", gap: 6, fontSize: 12, fontWeight: 600 }}>
              Branch
              <select value={branchFilter} onChange={(event) => setBranchFilter(event.target.value)}>
                <option value="">All branches</option>
                {branchOptions.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
          )}
          <button
            type="button"
            className="button-secondary"
            onClick={exportCsv}
            disabled={loading || !analytics}
          >
            Export CSV
          </button>
          <button
            type="button"
            className="button-primary"
            onClick={() => window.print()}
            disabled={loading}
          >
            Print / Save PDF
          </button>
          <button type="button" className="button-secondary no-print" onClick={() => setTextOpen((v) => !v)} disabled={loading || !analytics}>
            {textOpen ? "Hide text summary" : "Text summary for WhatsApp"}
          </button>
        </div>
        {textOpen && analytics && (
          <div className="no-print" style={{ display: "grid", gap: 8, margin: "12px 0" }}>
            <p style={{ margin: 0, color: "#59665d" }}>Report for the dates chosen above, with profit, credit and what is running low. Pick Today at closing time, or Yesterday in the morning. You can edit it before copying.</p>
            <textarea id="summary-text-box" key={summaryText} defaultValue={summaryText} rows={12} style={{ width: "100%", fontFamily: "inherit", padding: 10, borderRadius: 8, border: "1px solid #cfd8d2" }} />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button type="button" className="button-secondary" onClick={copySummary}>{copied ? "Copied" : "Copy text"}</button>
              <input value={waPhone} onChange={(e) => setWaPhone(e.target.value)} inputMode="tel" placeholder="Owner WhatsApp, e.g. 0712 345 678" aria-label="WhatsApp number" style={{ minWidth: 220 }} />
              <button type="button" className="button-primary" onClick={openWhatsApp}>Send on WhatsApp</button>
            </div>
            {waError && <small role="alert" style={{ color: "#b42318" }}>{waError}</small>}
          </div>
        )}


        {startDate > endDate && (
          <p role="alert" className="supplier-notice supplier-error">
            The start date must be on or before the end date.
          </p>
        )}
      </article>

      {analytics?.records?.truncated && (
        <p className="customer-notice" role="status">
          This period has more than {analytics.records.limit} records. The totals below include everything,
          but the tables and CSV list only the newest {analytics.records.limit} of each kind. Choose a shorter period to see them all.
        </p>
      )}

      <article className="panel" style={{ padding: 24 }}>
        <SectionHeading
          title="Performance summary"
          description={`${startDate} to ${endDate}`}
        />

        <div className="supplier-summary">
          {summaryCards.map((card) => (
            <div key={card.label}>
              <span className="supplier-summary-label">{card.label}</span>
              <strong>{loading ? "—" : card.value}</strong>
            </div>
          ))}
        </div>

        <div style={{ ...metricGridStyle, marginTop: 22 }}>
          <Metric
            label="Net cash movement"
            value={loading ? "—" : money(totals.cashMovement)}
            detail="Collections less refunds, supplier payments and expenses paid in the period. Not accounting profit."
          />
          <Metric
            label="Sales transactions"
            value={loading ? "—" : String(summary?.salesCount ?? 0)}
          />
          <Metric
            label="Purchase transactions"
            value={loading ? "—" : String(summary?.purchaseCount ?? 0)}
          />
          <Metric
            label="Expense records"
            value={loading ? "—" : String(summary?.expenseCount ?? 0)}
          />
        </div>
      </article>

      <article className="panel" style={{ padding: 24 }}>
        <SectionHeading
          title="Profit and loss"
          description="Estimated trading performance for the selected period"
        />

        <div className="supplier-summary">
          <div>
            <span className="supplier-summary-label">Net sales excluding sales tax</span>
            <strong>{loading ? "—" : money(summary?.netSales ?? 0)}</strong>
          </div>
          <div>
            <span className="supplier-summary-label">Cost of goods sold</span>
            <strong>{loading ? "—" : money(summary?.costOfGoodsSold ?? 0)}</strong>
          </div>
          <div>
            <span className="supplier-summary-label">Gross profit</span>
            <strong>{loading ? "—" : money(summary?.grossProfit ?? 0)}</strong>
          </div>
          <div>
            <span className="supplier-summary-label">Operating expenses</span>
            <strong>{loading ? "—" : money(summary?.totalExpenses ?? 0)}</strong>
          </div>
          <div>
            <span className="supplier-summary-label">Estimated net profit</span>
            <strong>{loading ? "—" : money(summary?.netProfit ?? 0)}</strong>
          </div>
        </div>
        <small>
          This is an operational estimate based on recorded sales, historical
          item costs and expenses. It is not a substitute for formal accounts
          or tax reporting.
        </small>
      </article>

      <article className="panel" style={{ padding: 24 }}>
        <SectionHeading
          title="Revenue and expenses trend"
          description={
            analytics?.period.grouping === "monthly"
              ? "Monthly net sales and recorded expenses"
              : "Daily net sales and recorded expenses"
          }
        />

        {loading ? (
          <p>Loading trend data...</p>
        ) : analytics?.trends.length ? (
          <div style={sectionStyle}>
            {analytics.trends.map((item) => (
              <div key={item.date} style={{ display: "grid", gap: 7 }}>
                <strong style={{ fontSize: 13 }}>{dateLabel(item.date)}</strong>
                <div style={{ display: "grid", gap: 5 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ width: 76, fontSize: 12 }}>Revenue</span>
                    <div style={{ flex: 1, background: "var(--border-color, #e5e7eb)", borderRadius: 5, overflow: "hidden", height: 10 }}>
                      <div style={{ width: `${Math.max(0, (item.revenue / trendMaximum) * 100)}%`, height: "100%", background: "#23866b", borderRadius: 5 }} />
                    </div>
                    <strong style={{ minWidth: 125, textAlign: "right", fontSize: 12 }}>{money(item.revenue)}</strong>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ width: 76, fontSize: 12 }}>Expenses</span>
                    <div style={{ flex: 1, background: "var(--border-color, #e5e7eb)", borderRadius: 5, overflow: "hidden", height: 10 }}>
                      <div style={{ width: `${Math.max(0, (item.expenses / trendMaximum) * 100)}%`, height: "100%", background: "#c28b42", borderRadius: 5 }} />
                    </div>
                    <strong style={{ minWidth: 125, textAlign: "right", fontSize: 12 }}>{money(item.expenses)}</strong>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="empty-row">No trend data for this reporting period.</p>
        )}
      </article>

      <article className="panel" style={{ padding: 24 }}>
        <SectionHeading
          title="Best-selling products"
          description="Top products ranked by quantity sold"
        />

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>SKU</th>
                <th>Quantity sold</th>
                <th>Sales</th>
                <th>Cost</th>
                <th>Gross profit</th>
              </tr>
            </thead>
            <tbody>
              {analytics?.bestSellingProducts.map((item) => (
                <tr key={item.productId}>
                  <td><strong>{item.productName}</strong></td>
                  <td>{item.sku || "—"}</td>
                  <td>
                    <div style={{ display: "grid", gap: 5 }}>
                      <span>{item.quantitySold.toLocaleString("en-KE")}</span>
                      <div style={{ height: 5, background: "var(--border-color, #e5e7eb)", borderRadius: 5, overflow: "hidden" }}>
                        <div style={{ width: `${Math.max(0, (item.quantitySold / productMaximum) * 100)}%`, height: "100%", background: "#23866b" }} />
                      </div>
                    </div>
                  </td>
                  <td>{money(item.grossSales)}</td>
                  <td>{money(item.costOfGoodsSold)}</td>
                  <td><strong>{money(item.grossProfit)}</strong></td>
                </tr>
              ))}
              {!loading && !analytics?.bestSellingProducts.length && (
                <tr><td colSpan={6} className="empty-row">No product sales in this period.</td></tr>
              )}
              {loading && <tr><td colSpan={6}>Loading product performance...</td></tr>}
            </tbody>
          </table>
        </div>
      </article>

      <article className="panel" style={{ padding: 24 }}>
        <SectionHeading title="Customer debt" description="Who owes you now. New debt and collections are for the period selected above." />
        <p style={{ margin: "0 0 12px" }}>
          Outstanding now: <strong>{money(analytics?.debts?.totalOutstanding ?? 0)}</strong>
          {" · "}New debt this period: <strong>{money(analytics?.debts?.newDebtInPeriod ?? 0)}</strong>
          {" · "}Collected this period: <strong>{money(analytics?.debts?.collectedInPeriod ?? 0)}</strong>
          {" · "}Age: 0-30 days {money(analytics?.debts?.aging.days0to30 ?? 0)}, 31-60 days {money(analytics?.debts?.aging.days31to60 ?? 0)}, over 60 days {money(analytics?.debts?.aging.days61plus ?? 0)}
        </p>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Customer</th><th>Unpaid sales</th><th>Owed</th><th>Oldest sale</th></tr></thead>
            <tbody>
              {analytics?.debts?.customers.map((d) => (
                <tr key={d.customerId ?? "none"}>
                  <td><strong>{d.customerName}</strong></td>
                  <td>{d.unpaidSales}</td>
                  <td>{money(d.owed)}</td>
                  <td>{new Date(d.oldestSaleDate).toLocaleDateString("en-KE")}</td>
                </tr>
              ))}
              {!loading && !analytics?.debts?.customers.length && (
                <tr><td colSpan={4} className="empty-row">Nobody owes anything.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </article>

      <article className="panel" style={{ padding: 24 }}>
        <SectionHeading title="Sales by sale type" description="Walk-in, online and other sales, net of VAT" />
        <div className="table-scroll">
          <table>
            <thead><tr><th>Sale type</th><th>Sales</th><th>Net sales</th></tr></thead>
            <tbody>
              {analytics?.salesByChannel?.map((item) => (
                <tr key={item.channel}>
                  <td><strong>{({ walk_in: "Walk-in", online: "Online", phone: "Phone order", delivery: "Delivery", other: "Other" } as Record<string, string>)[item.channel] ?? item.channel}</strong></td>
                  <td>{item.salesCount}</td>
                  <td>{money(item.netSales)}</td>
                </tr>
              ))}
              {!loading && !analytics?.salesByChannel?.length && (
                <tr><td colSpan={3} className="empty-row">No sales in this period.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </article>

      <article className="panel" style={{ padding: 24 }}>
        <SectionHeading
          title="Sales by category"
          description="Net sales (before VAT) grouped by each product's current category"
        />

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Category</th>
                <th>Net sales</th>
                <th>Cost</th>
                <th>Gross profit</th>
              </tr>
            </thead>
            <tbody>
              {analytics?.salesByCategory?.map((item) => (
                <tr key={item.categoryId ?? "none"}>
                  <td><strong>{item.categoryName}</strong></td>
                  <td>{money(item.netSales)}</td>
                  <td>{money(item.costOfGoodsSold)}</td>
                  <td><strong>{money(item.grossProfit)}</strong></td>
                </tr>
              ))}
              {!loading && !analytics?.salesByCategory?.length && (
                <tr><td colSpan={4} className="empty-row">No sales in this period.</td></tr>
              )}
              {loading && <tr><td colSpan={4}>Loading categories...</td></tr>}
            </tbody>
          </table>
        </div>
      </article>

      <InsightsPanel />
      <VatReportPanel startDate={startDate} endDate={endDate} />

      <article className="panel" style={{ padding: 24 }}>
        <SectionHeading
          title="Payment method analysis"
          description="Actual payment transactions recorded during the selected period"
        />

        {loading ? (
          <p>Loading payment analysis...</p>
        ) : analytics?.paymentMethods.length ? (
          <div style={sectionStyle}>
            {analytics.paymentMethods.map((item) => (
              <div key={item.method} style={{ display: "grid", gap: 6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                  <strong style={{ textTransform: "capitalize" }}>{item.method}</strong>
                  <strong>{money(item.amount)}</strong>
                </div>
                <div style={{ height: 9, background: "var(--border-color, #e5e7eb)", borderRadius: 6, overflow: "hidden" }}>
                  <div style={{ width: `${Math.max(0, (item.amount / paymentMaximum) * 100)}%`, height: "100%", background: "#23866b", borderRadius: 6 }} />
                </div>
                <small>{item.transactions} transaction(s)</small>
              </div>
            ))}
          </div>
        ) : (
          <p className="empty-row">No payment transactions in this period.</p>
        )}
      </article>

      <article className="panel" style={{ padding: 24 }}>
        <SectionHeading
          title="Purchase breakdown"
          description="Purchase value and payments grouped by supplier"
        />

        <div className="table-scroll">
          <table>
            <thead>
              <tr><th>Supplier</th><th>Purchase value</th><th>Amount paid</th><th>Outstanding</th></tr>
            </thead>
            <tbody>
              {analytics?.purchaseBreakdown.map((item) => (
                <tr key={item.supplierId}>
                  <td><strong>{item.supplierName}</strong></td>
                  <td>{money(item.purchaseValue)}</td>
                  <td>{money(item.amountPaid)}</td>
                  <td>{money(item.purchaseValue - item.amountPaid)}</td>
                </tr>
              ))}
              {!loading && !analytics?.purchaseBreakdown.length && (
                <tr><td colSpan={4} className="empty-row">No supplier purchases in this period.</td></tr>
              )}
              {loading && <tr><td colSpan={4}>Loading purchase breakdown...</td></tr>}
            </tbody>
          </table>
        </div>
      </article>

      <article className="panel" style={{ padding: 24 }}>
        <SectionHeading
          title="Expense breakdown"
          description="Recorded operating expenses grouped by category"
        />

        <div className="table-scroll">
          <table>
            <thead>
              <tr><th>Category</th><th>Transactions</th><th>Amount</th></tr>
            </thead>
            <tbody>
              {analytics?.expenseBreakdown.map((item) => (
                <tr key={item.category}>
                  <td><strong>{item.category}</strong></td>
                  <td>{item.transactions}</td>
                  <td>{money(item.amount)}</td>
                </tr>
              ))}
              {!loading && !analytics?.expenseBreakdown.length && (
                <tr><td colSpan={3} className="empty-row">No expense records in this period.</td></tr>
              )}
              {loading && <tr><td colSpan={3}>Loading expense breakdown...</td></tr>}
            </tbody>
          </table>
        </div>
      </article>

      <article className="panel" style={{ padding: 24 }}>
        <div className="panel-heading">
          <div>
            <h2>Sales report</h2>
            <p>Sales recorded during the selected period</p>
          </div>
          <strong>{money(totals.salesRevenue)}</strong>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr><th>Receipt</th><th>Customer</th><th>Date</th><th>Collected</th><th>Outstanding</th><th>Total</th></tr>
            </thead>
            <tbody>
              {reportSales.map((item) => (
                <tr key={item.id}>
                  <td><strong>{item.receiptNumber}</strong></td>
                  <td>{item.customerName || "Walk-in customer"}</td>
                  <td>{dateLabel(item.saleDate || item.createdAt)}</td>
                  <td>{money(amount(item.amountPaid))}</td>
                  <td>{money(amount(item.balanceDue))}</td>
                  <td><strong>{money(amount(item.total))}</strong></td>
                </tr>
              ))}
              {!loading && reportSales.length === 0 && (
                <tr><td colSpan={6} className="empty-row">No sales in this reporting period.</td></tr>
              )}
              {loading && <tr><td colSpan={6}>Loading sales report...</td></tr>}
            </tbody>
          </table>
        </div>
      </article>

      <article className="panel" style={{ padding: 24 }}>
        <div className="panel-heading">
          <div>
            <h2>Purchases report</h2>
            <p>Supplier purchases and payment obligations</p>
          </div>
          <strong>{money(totals.purchaseValue)}</strong>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr><th>Supplier</th><th>Invoice</th><th>Date</th><th>Paid</th><th>Outstanding</th><th>Total</th></tr>
            </thead>
            <tbody>
              {reportPurchases.map((item) => (
                <tr key={item.id}>
                  <td>{item.supplierName}</td>
                  <td>{item.invoiceNumber || "—"}</td>
                  <td>{dateLabel(item.purchaseDate)}</td>
                  <td>{money(amount(item.amountPaid))}</td>
                  <td>{money(amount(item.balanceDue))}</td>
                  <td><strong>{money(amount(item.total))}</strong></td>
                </tr>
              ))}
              {!loading && reportPurchases.length === 0 && (
                <tr><td colSpan={6} className="empty-row">No purchases in this reporting period.</td></tr>
              )}
              {loading && <tr><td colSpan={6}>Loading purchases report...</td></tr>}
            </tbody>
          </table>
        </div>
      </article>

      <article className="panel" style={{ padding: 24 }}>
        <div className="panel-heading">
          <div>
            <h2>Expenses report</h2>
            <p>Recorded operating expenses</p>
          </div>
          <strong>{money(totals.expenseTotal)}</strong>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr><th>Category</th><th>Description</th><th>Date</th><th>Payment method</th><th>Reference</th><th>Amount</th></tr>
            </thead>
            <tbody>
              {reportExpenses.map((item) => (
                <tr key={item.id}>
                  <td>{item.category}</td>
                  <td>{item.description || "—"}</td>
                  <td>{dateLabel(item.expenseDate)}</td>
                  <td>{item.paymentMethod || "—"}</td>
                  <td>{item.reference || "—"}</td>
                  <td><strong>{money(amount(item.amount))}</strong></td>
                </tr>
              ))}
              {!loading && reportExpenses.length === 0 && (
                <tr><td colSpan={6} className="empty-row">No expenses in this reporting period.</td></tr>
              )}
              {loading && <tr><td colSpan={6}>Loading expenses report...</td></tr>}
            </tbody>
          </table>
        </div>
      </article>
      <EtimsReports />
    </section>
  );
}

