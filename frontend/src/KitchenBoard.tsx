import { useCallback, useEffect, useState } from "react";
import { Check, RotateCcw } from "lucide-react";
import { apiRequest } from "./api/client";
import { notify } from "./toast";
import "./KitchenBoard.css";

type Item = { id: string; name: string; quantity: string; note: string | null; addons: string[]; readyAt: string | null };
type Ticket = { id: string; table: string; guest: string | null; sentAt: string; items: Item[] };
type Board = { waiting: Ticket[]; ready: Ticket[] };

const tok = () => sessionStorage.getItem("pos_token") ?? "";
const biz = () => sessionStorage.getItem("pos_business_id") ?? "";
const mins = (iso: string, now: number) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));

/** What the kitchen has to cook, oldest first. Tap Ready when a ticket is done; the waiter sees it on the table. Refreshes by itself. */
export default function KitchenBoard() {
  const [board, setBoard] = useState<Board | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await apiRequest<Board>("/hotel/kitchen", { token: tok(), businessId: biz() });
      setBoard(r.data ?? { waiting: [], ready: [] }); setError(""); setNow(Date.now());
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load the kitchen."); }
  }, []);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => { if (!document.hidden && navigator.onLine) void load(); }, 10000);
    const tick = window.setInterval(() => setNow(Date.now()), 30000);
    return () => { window.clearInterval(t); window.clearInterval(tick); };
  }, [load]);

  async function act(path: string, done?: string) {
    if (busy) return;
    setBusy(true);
    try { await apiRequest(`/hotel/kitchen/${path}`, { method: "POST", token: tok(), businessId: biz(), body: {} }); if (done) notify.success(done); await load(); }
    catch (e) { notify.error(e instanceof Error ? e.message : "That did not work."); await load(); }
    finally { setBusy(false); }
  }

  if (!board) return <section className="inventory-panel"><p className="inventory-muted">{error || "Loading the kitchen..."}</p></section>;
  return (
    <section className="kb" aria-label="Kitchen">
      <header className="kb-head">
        <div><h2>Kitchen</h2><p>{board.waiting.length === 0 ? "Nothing waiting. New orders appear here when a waiter taps Send to kitchen." : `${board.waiting.length} ${board.waiting.length === 1 ? "order" : "orders"} to cook, oldest first.`}</p></div>
        <button type="button" className="pos-secondary-button" onClick={() => void load()} disabled={busy}>Refresh</button>
      </header>
      {error && <p role="alert" className="kb-error">{error} Showing the last update.</p>}
      <div className="kb-grid">
        {board.waiting.map((o) => {
          const wait = mins(o.sentAt, now);
          return (
            <article key={o.id} className={`kb-ticket${wait >= 20 ? " late" : wait >= 10 ? " slow" : ""}`}>
              <header>
                <strong>{o.table}</strong>
                <span>{wait === 0 ? "just now" : `${wait} min`}</span>
              </header>
              {o.guest && <p className="kb-guest">{o.guest}</p>}
              <ul>
                {o.items.map((i) => (
                  <li key={i.id} className={i.readyAt ? "done" : ""}>
                    <div>
                      <strong>{i.quantity} × {i.name}</strong>
                      {i.addons.length > 0 && <small>+ {i.addons.join(", ")}</small>}
                      {i.note && <small className="kb-note">{i.note}</small>}
                    </div>
                    {i.readyAt ? <span className="kb-tick" aria-label="Ready"><Check size={16} /></span> : o.items.length > 1 && <button type="button" className="kb-one" disabled={busy} onClick={() => void act(`orders/${o.id}/items/${i.id}/ready`)} aria-label={`${i.name} is ready`}>Ready</button>}
                  </li>
                ))}
              </ul>
              <button type="button" className="kb-ready" disabled={busy} onClick={() => void act(`orders/${o.id}/ready`, `${o.table} is ready to serve`)}>
                <Check size={18} aria-hidden="true" /> {o.items.some((i) => i.readyAt) ? "Rest is ready" : "All ready"}
              </button>
            </article>
          );
        })}
      </div>
      {board.ready.length > 0 && (
        <div className="kb-ready-strip">
          <h3>Ready to serve</h3>
          <ul>
            {board.ready.map((o) => (
              <li key={o.id}>
                <span><strong>{o.table}</strong> · {o.items.map((i) => `${i.quantity} ${i.name}`).join(", ")}</span>
                <button type="button" className="pos-secondary-button" disabled={busy} onClick={() => void act(`orders/${o.id}/undo`)} aria-label={`Take back ${o.table}`}><RotateCcw size={14} aria-hidden="true" /> Undo</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
