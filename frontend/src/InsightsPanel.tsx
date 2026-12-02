import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { money } from "./money";

/** Reports > What to buy, what is stuck, what earns: plain answers worked out from the shop's own sales. */
type Insights = {
  days: number; deadDays: number; coverDays: number; productsAnalysed: number;
  reorder: { id: string; name: string; unit: string; stock: number; soldPerDay: number; daysLeft: number; suggestedBuy: number; outOfStock: boolean }[];
  fast: { id: string; name: string; unit: string; unitsSold: number; soldPerDay: number; stock: number; daysLeft: number | null }[];
  dead: { capitalTied: number; count: number; items: { id: string; name: string; stock: number; capitalTied: number; lastSoldAt: string | null }[] };
  topProfit: { id: string; name: string; revenue: number; profit: number; marginPct: number }[];
  lowMargin: { id: string; name: string; revenue: number; profit: number; marginPct: number }[];
};

const card: React.CSSProperties = { background: "#fff", border: "1px solid #dfe7e1", borderRadius: 12, padding: 16, display: "grid", gap: 8, alignContent: "start" };
const row: React.CSSProperties = { display: "flex", justifyContent: "space-between", gap: 10, padding: "6px 0", borderTop: "1px solid #eef2ee", fontSize: 14 };
const sub: React.CSSProperties = { color: "#6b7a70", fontSize: 12 };
const num = (n: number) => n.toLocaleString("en-KE", { maximumFractionDigits: 1 });

export default function InsightsPanel() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Insights | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const token = sessionStorage.getItem("pos_token") ?? "";
    const businessId = sessionStorage.getItem("pos_business_id") ?? "";
    try { setData((await apiRequest<Insights>(`/reports/insights?days=${days}`, { token, businessId })).data ?? null); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load."); }
  }, [days]);
  useEffect(() => { void load(); }, [load]);

  if (error) return <p role="alert" style={{ color: "#b3412f" }}>{error}</p>;
  if (!data) return <p style={{ color: "#6b7a70" }}>Working out what to buy...</p>;

  const shopping = () => {
    const name = sessionStorage.getItem("pos_business_name") || "Shop";
    const lines = [`*${name} - to buy*`, ""];
    for (const r of data.reorder) lines.push(`- ${r.name}: buy ${r.suggestedBuy} (${r.outOfStock ? "finished" : `${num(r.stock)} left`})`);
    return lines.join("\n");
  };
  const copy = async () => {
    const text = shopping();
    try { await navigator.clipboard.writeText(text); }
    catch { const t = document.createElement("textarea"); t.value = text; document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove(); }
    setCopied(true); window.setTimeout(() => setCopied(false), 2500);
  };

  return (
    <section aria-label="Insights" style={{ display: "grid", gap: 14 }}>
      <div className="panel-heading" style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "end" }}>
        <div><h2>What to buy and what earns</h2><p>Worked out from your sales of the last {data.days} days.</p></div>
        <label style={{ fontSize: 12, display: "grid", gap: 4 }}>Look back
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ padding: 8, borderRadius: 8, border: "1px solid #cfd9d2" }}>
            <option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option>
          </select>
        </label>
      </div>
      <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
        <div style={card}>
          <strong>Buy soon</strong>
          <span style={sub}>Will run out within a week at the recent pace. The amount to buy covers {data.coverDays} days.</span>
          {data.reorder.length === 0 && <span style={{ fontSize: 14 }}>Nothing is about to run out.</span>}
          {data.reorder.slice(0, 12).map((r) => (
            <div key={r.id} style={row}><span>{r.name}<br /><span style={sub}>{r.outOfStock ? "Finished" : `${num(r.stock)} left, about ${num(r.daysLeft)} days`}</span></span><strong>Buy {r.suggestedBuy}</strong></div>
          ))}
          {data.reorder.length > 12 && <span style={sub}>and {data.reorder.length - 12} more in the copied list</span>}
          {data.reorder.length > 0 && <div><button type="button" className="button-secondary" onClick={() => void copy()}>{copied ? "Copied" : "Copy shopping list for WhatsApp"}</button></div>}
        </div>

        <div style={card}>
          <strong>Selling fastest</strong>
          {data.fast.length === 0 && <span style={{ fontSize: 14 }}>No sales in this period yet.</span>}
          {data.fast.slice(0, 8).map((r) => (
            <div key={r.id} style={row}><span>{r.name}<br /><span style={sub}>{r.daysLeft === null ? "" : `${num(r.stock)} left, about ${num(r.daysLeft)} days`}</span></span><strong>{num(r.unitsSold)} sold</strong></div>
          ))}
        </div>

        <div style={card}>
          <strong>Not selling</strong>
          <span style={sub}>In stock but not sold for {data.deadDays} days. Money tied up: <strong>{money(data.dead.capitalTied)}</strong>. Consider a discount or an offer.</span>
          {data.dead.items.length === 0 && <span style={{ fontSize: 14 }}>Everything in stock has sold recently.</span>}
          {data.dead.items.slice(0, 10).map((r) => (
            <div key={r.id} style={row}><span>{r.name}<br /><span style={sub}>{num(r.stock)} in stock · {r.lastSoldAt ? `last sold ${new Date(r.lastSoldAt).toLocaleDateString("en-KE", { dateStyle: "medium" })}` : "never sold"}</span></span><strong>{money(r.capitalTied)}</strong></div>
          ))}
          {data.dead.count > 10 && <span style={sub}>and {data.dead.count - 10} more</span>}
        </div>

        <div style={card}>
          <strong>Earning the most</strong>
          {data.topProfit.length === 0 && <span style={{ fontSize: 14 }}>No sales in this period yet.</span>}
          {data.topProfit.slice(0, 8).map((r) => (
            <div key={r.id} style={row}><span>{r.name}<br /><span style={sub}>{num(r.marginPct)}% profit on each sale</span></span><strong>{money(r.profit)}</strong></div>
          ))}
        </div>

        {data.lowMargin.length > 0 && (
          <div style={card}>
            <strong>Earning very little</strong>
            <span style={sub}>Less than 15% left after the buying price. Check the selling price.</span>
            {data.lowMargin.map((r) => (
              <div key={r.id} style={row}><span>{r.name}</span><strong>{num(r.marginPct)}%</strong></div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
