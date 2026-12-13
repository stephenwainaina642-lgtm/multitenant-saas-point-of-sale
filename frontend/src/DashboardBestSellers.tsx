import { useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import "./DashboardBestSellers.css";

type Row = { productId: string; productName: string; quantitySold: number; grossSales: number };

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The dishes or products that sold most in the last 30 days, as bars. Hidden when there is nothing to show or the role cannot see reports. */
export default function DashboardBestSellers({ onOpenReports }: { onOpenReports: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const allowed = can("reports.view");

  useEffect(() => {
    if (!allowed || !navigator.onLine) return;
    const token = sessionStorage.getItem("pos_token") ?? "";
    const businessId = sessionStorage.getItem("pos_business_id") ?? "";
    const end = new Date(); const start = new Date(); start.setDate(end.getDate() - 29);
    let live = true;
    apiRequest<{ bestSellingProducts?: Row[] }>(`/reports?startDate=${iso(start)}&endDate=${iso(end)}`, { token, businessId })
      .then((r) => { if (live) setRows((r.data?.bestSellingProducts ?? []).slice(0, 6)); })
      .catch(() => { if (live) setRows([]); });
    return () => { live = false; };
  }, [allowed]);

  if (!allowed || !rows || rows.length === 0) return null;
  const top = Math.max(...rows.map((r) => r.quantitySold), 1);
  return (
    <section className="bs" aria-label="Best sellers">
      <header className="bs-head">
        <div><h2>Best sellers</h2><p>Last 30 days, by number sold</p></div>
        <button type="button" onClick={onOpenReports}>Full report</button>
      </header>
      <ol className="bs-list">
        {rows.map((r, i) => (
          <li key={r.productId}>
            <span className="bs-rank">{i + 1}</span>
            <div className="bs-body">
              <div className="bs-line"><strong>{r.productName}</strong><span>{Number(r.quantitySold).toLocaleString("en-KE")} sold · {money(r.grossSales)}</span></div>
              <div className="bs-bar"><i style={{ width: `${Math.max(4, (r.quantitySold / top) * 100)}%` }} /></div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
