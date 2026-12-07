import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/manrope";
import "./platform-admin.css";
import { useEffect, useState } from "react";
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

/** Smooth area chart for a time series (dark panels). */
export function AreaChart({ data, id = "ac" }: { data: { label: string; value: number }[]; id?: string }) {
  if (data.length < 2 || data.every((d) => d.value === 0)) return <p className="pc-empty pc-empty-dark">Money collected will chart here once payments are approved.</p>;
  const W = 440, H = 170, px = 14, top = 26, bottom = 24;
  const max = Math.max(1, ...data.map((d) => d.value));
  const pts = data.map((d, i) => ({ x: px + (i * (W - px * 2)) / (data.length - 1), y: top + (1 - d.value / max) * (H - top - bottom), ...d }));
  let line = `M ${pts[0]!.x} ${pts[0]!.y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!, p1 = pts[i]!, p2 = pts[i + 1]!, p3 = pts[i + 2] ?? p2;
    line += ` C ${p1.x + (p2.x - p0.x) / 6} ${p1.y + (p2.y - p0.y) / 6}, ${p2.x - (p3.x - p1.x) / 6} ${p2.y - (p3.y - p1.y) / 6}, ${p2.x} ${p2.y}`;
  }
  const last = pts[pts.length - 1]!;
  const area = `${line} L ${last.x} ${H - bottom} L ${pts[0]!.x} ${H - bottom} Z`;
  const every = data.length > 8 ? 2 : 1;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="pc-area" role="img" aria-label={`Money collected per month: ${data.map((d) => `${d.label} ${money(d.value)}`).join(", ")}`}>
      <defs>
        <linearGradient id={`${id}-f`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#7ee0b0" stopOpacity=".5" /><stop offset="1" stopColor="#7ee0b0" stopOpacity="0" /></linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((f) => <line key={f} x1={px} x2={W - px} y1={top + f * (H - top - bottom)} y2={top + f * (H - top - bottom)} stroke="rgba(255,255,255,.07)" />)}
      <path d={area} fill={`url(#${id}-f)`} />
      <path d={line} fill="none" stroke="#7ee0b0" strokeWidth="2.5" strokeLinecap="round" />
      <circle cx={last.x} cy={last.y} r="9" fill="#7ee0b0" opacity=".18" />
      <circle cx={last.x} cy={last.y} r="4.5" fill="#0f2a20" stroke="#7ee0b0" strokeWidth="2.5" />
      <text x={Math.min(last.x, W - 40)} y={Math.max(last.y - 14, 12)} textAnchor="middle" className="pc-area-val">{money(last.value)}</text>
      {pts.map((p, i) => (i % every === 0 || i === pts.length - 1) && <text key={p.label + i} x={p.x} y={H - 6} textAnchor="middle" className="pc-area-lab">{p.label}</text>)}
    </svg>
  );
}

/** Counts up to a number once, then stays. Respects reduced motion. */
export function CountUp({ value, format }: { value: number; format: (n: number) => string }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!value || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) { setN(value); return; }
    let raf = 0; const t0 = performance.now(), dur = 1100;
    const step = (t: number) => { const k = Math.min(1, (t - t0) / dur); setN(value * (1 - Math.pow(1 - k, 3))); if (k < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{format(Math.round(n))}</>;
}
