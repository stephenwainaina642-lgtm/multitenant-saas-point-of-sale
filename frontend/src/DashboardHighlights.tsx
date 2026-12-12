import { money } from "./money";
import "./DashboardHighlights.css";

export type Highlight = {
  id: string; module: string; label: string; value: number | string; format: "number" | "money" | "text";
  note?: string; tone: "ok" | "warn" | "bad" | "info"; page: string;
};

const show = (h: Highlight) => (h.format === "money" ? money(Number(h.value)) : h.format === "number" ? Number(h.value).toLocaleString("en-KE") : String(h.value));

/** Cards for the features this client has switched on. Each opens the screen it describes. Cards needing attention come first. */
export default function DashboardHighlights({ tiles, onOpen }: { tiles: Highlight[]; onOpen: (page: string) => void }) {
  if (tiles.length === 0) return null;
  const rank = { bad: 0, warn: 1, info: 2, ok: 3 } as const;
  const sorted = [...tiles].sort((a, b) => rank[a.tone] - rank[b.tone]);
  const attention = tiles.filter((t) => t.tone === "bad" || t.tone === "warn").length;
  return (
    <section className="dh" aria-label="Your business today">
      <header className="dh-head">
        <h2>Your business today</h2>
        <p>{attention > 0 ? `${attention} thing${attention === 1 ? "" : "s"} need${attention === 1 ? "s" : ""} your attention.` : "Nothing needs your attention right now."}</p>
      </header>
      <div className="dh-grid">
        {sorted.map((t) => (
          <button key={t.id} type="button" className={`dh-card ${t.tone}`} onClick={() => onOpen(t.page)}>
            <span className="dh-label">{t.label}</span>
            <span className="dh-value">{show(t)}</span>
            {t.note && <span className="dh-note">{t.note}</span>}
          </button>
        ))}
      </div>
    </section>
  );
}
