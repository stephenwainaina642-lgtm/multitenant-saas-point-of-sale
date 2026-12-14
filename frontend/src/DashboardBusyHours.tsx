import { useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { can } from "./permissions";
import { money } from "./money";
import "./DashboardBusyHours.css";

type Hour = { hour: number; sales: number; total: number };
type Data = { hours: Hour[]; days: number; busiest: number | null; totalSales: number };

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const label = (h: number) => `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? "am" : "pm"}`;

/** When the shop sells most, hour by hour over the last 14 days. Hidden when there are too few sales or the role cannot see reports. */
export default function DashboardBusyHours() {
  const [data, setData] = useState<Data | null>(null);
  const allowed = can("reports.view");

  useEffect(() => {
    if (!allowed || !navigator.onLine) return;
    const token = sessionStorage.getItem("pos_token") ?? "";
    const businessId = sessionStorage.getItem("pos_business_id") ?? "";
    const end = new Date(); const start = new Date(); start.setDate(end.getDate() - 13);
    let live = true;
    apiRequest<Data>(`/reports/busy-hours?startDate=${iso(start)}&endDate=${iso(end)}`, { token, businessId })
      .then((r) => { if (live) setData(r.data ?? null); })
      .catch(() => { if (live) setData(null); });
    return () => { live = false; };
  }, [allowed]);

  if (!allowed || !data || data.totalSales < 5 || data.busiest === null) return null;
  const active = data.hours.filter((h) => h.sales > 0).map((h) => h.hour);
  const from = Math.min(...active), to = Math.max(...active);
  const shown = data.hours.filter((h) => h.hour >= from && h.hour <= to);
  const top = Math.max(...shown.map((h) => h.total), 1);
  const best = data.hours[data.busiest]!;
  return (
    <section className="bh" aria-label="Busy hours">
      <header className="bh-head">
        <h2>Busy hours</h2>
        <p>Busiest at <strong>{label(data.busiest)} to {label((data.busiest + 1) % 24)}</strong>, about {money(best.total / data.days)} a day. Last 14 days.</p>
      </header>
      <ol className="bh-bars">
        {shown.map((h) => (
          <li key={h.hour} className={h.hour === data.busiest ? "top" : ""} title={`${label(h.hour)}: ${h.sales} sales, ${money(h.total)}`}>
            <i style={{ height: `${Math.max(h.total > 0 ? 4 : 0, Math.round((h.total / top) * 100))}%` }} />
            <span>{label(h.hour)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
