import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/manrope";
import "./platform-admin.css";
import { money } from "./money";

/** Small dependency-free SVG charts for the platform consoles. Colours are never the only signal: every slice and bar is labelled. */
export const CHART = { green: "#176b4d", mint: "#58b38a", gold: "#d9a21b", rose: "#d2574d", slate: "#8da197", track: "#e4ece7" };

export type Slice = { label: string; value: number; color: string };

export function Donut({ slices, centre, caption, size = 132 }: { slices: Slice[]; centre: string | number; caption: string; size?: number }) {
  const total = slices.reduce((n, s) => n + s.value, 0);
  const r = 46, c = 2 * Math.PI * r;
  let off = 0;
  return (
    <div className="pc-donut">
      <svg viewBox="0 0 120 120" width={size} height={size} role="img" aria-label={`${caption}: ${slices.map((s) => `${s.label} ${s.value}`).join(", ")}`}>
        <circle cx="60" cy="60" r={r} fill="none" stroke={CHART.track} strokeWidth="14" />
        {total > 0 && slices.filter((s) => s.value > 0).map((s) => {
          const len = (s.value / total) * c;
          const el = <circle key={s.label} cx="60" cy="60" r={r} fill="none" stroke={s.color} strokeWidth="14" strokeDasharray={`${Math.max(len - 1.5, 0.5)} ${c}`} strokeDashoffset={-off} transform="rotate(-90 60 60)" />;
          off += len;
          return el;
        })}
        <text x="60" y="58" textAnchor="middle" className="pc-donut-n">{centre}</text>
        <text x="60" y="74" textAnchor="middle" className="pc-donut-c">{caption}</text>
      </svg>
      <ul className="pc-legend">
        {slices.map((s) => <li key={s.label}><i style={{ background: s.color }} />{s.label}<b>{s.value}</b></li>)}
      </ul>
    </div>
  );
}

export function Bars({ rows, empty = "Nothing to show yet." }: { rows: { label: string; value: number }[]; empty?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) return <p className="pc-empty">{empty}</p>;
  return (
    <div className="pc-bars">
      {rows.map((r) => (
        <div key={r.label} className="pc-bar">
          <span className="pc-bar-top"><span>{r.label}</span><b>{money(r.value)}</b></span>
          <span className="pc-track"><i style={{ width: `${Math.max(3, (r.value / max) * 100)}%` }} /></span>
        </div>
      ))}
    </div>
  );
}

/** Vertical columns, one per month. */
export function Columns({ data, empty = "Nothing to show yet." }: { data: { label: string; value: number }[]; empty?: string }) {
  if (data.length === 0 || data.every((d) => d.value === 0)) return <p className="pc-empty">{empty}</p>;
  const max = Math.max(1, ...data.map((d) => d.value));
  const W = 320, H = 130, pad = 18, bw = Math.min(34, (W - pad * 2) / data.length - 8);
  const step = (W - pad * 2) / data.length;
  return (
    <svg viewBox={`0 0 ${W} ${H + 22}`} className="pc-cols" role="img" aria-label={`Monthly totals: ${data.map((d) => `${d.label} ${money(d.value)}`).join(", ")}`}>
      <line x1={pad} x2={W - pad} y1={H} y2={H} stroke={CHART.track} />
      {data.map((d, i) => {
        const h = Math.max(2, (d.value / max) * (H - 24));
        const x = pad + step * i + (step - bw) / 2;
        return (
          <g key={d.label}>
            <rect x={x} y={H - h} width={bw} height={h} rx="5" fill={i === data.length - 1 ? CHART.green : CHART.mint} />
            <text x={x + bw / 2} y={H - h - 5} textAnchor="middle" className="pc-val">{d.value >= 1000 ? `${Math.round(d.value / 1000)}k` : d.value}</text>
            <text x={x + bw / 2} y={H + 15} textAnchor="middle" className="pc-lab">{d.label}</text>
          </g>
        );
      })}
    </svg>
  );
}
