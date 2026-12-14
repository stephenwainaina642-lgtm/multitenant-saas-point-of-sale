import { CircleHelp, RotateCcw, Send, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { apiRequest } from "./api/client";
import "./HelpChat.css";

type Reply = { title: string; answer: string; suggestions: string[]; source: "ai" | "guide" | "data"; note?: string; rows?: { label: string; value: string }[]; reset?: boolean };
type Turn = { id: number; role: "me" | "bot"; text: string; title?: string; rows?: Reply["rows"]; note?: string };

const HELLO: Turn = { id: 0, role: "bot", title: "How can I help?", text: "Ask me how to do anything in nexaPOS, such as taking an order, closing the day or adding a product. I give the steps one by one, and you can keep asking." };

/** A help window that explains the screens of the app step by step and remembers the conversation. */
export default function HelpChat() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([HELLO]);
  const [chips, setChips] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const next = useRef(1);

  useEffect(() => {
    if (!open || chips.length) return;
    apiRequest<string[]>("/assistant/chat/starters", { token, businessId } as never).then((r) => setChips(r.data ?? [])).catch(() => setChips([]));
  }, [open, chips.length, token, businessId]);

  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [turns, busy, open]);
  useEffect(() => { if (open) window.setTimeout(() => box.current?.focus(), 50); }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  async function send(q: string, reset = false) {
    const message = q.trim();
    if ((!message && !reset) || busy) return;
    if (!reset) { setTurns((t) => [...t, { id: next.current++, role: "me", text: message }]); setText(""); }
    setBusy(true);
    try {
      const r = await apiRequest<Reply>("/assistant/chat", { method: "POST", token, businessId, body: { message: message || "hello", ...(reset && { reset: true }) } } as never);
      const d = r.data;
      if (reset) { setTurns([HELLO]); setChips([]); return; }
      if (d) {
        setTurns((t) => [...t, { id: next.current++, role: "bot", title: d.title, text: d.answer, rows: d.rows, note: d.note }]);
        if (d.suggestions?.length) setChips(d.suggestions);
      }
    } catch (e) {
      setTurns((t) => [...t, { id: next.current++, role: "bot", title: "Could not answer", text: e instanceof Error ? e.message : "Something went wrong. Try again in a moment." }]);
    } finally { setBusy(false); }
  }

  return (
    <>
      <button type="button" className="icon-button help-button" aria-label="Help: ask how to use nexaPOS" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <CircleHelp size={18} aria-hidden="true" />
      </button>
      {open && (
        <div className="help-overlay" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <section className="help-sheet" role="dialog" aria-modal="true" aria-label="Help assistant">
            <header className="help-head">
              <div><h2>Help</h2><p>Step-by-step answers for every screen</p></div>
              <div className="help-head-actions">
                <button type="button" className="help-icon" onClick={() => void send("", true)} aria-label="Start a new conversation" title="Start over"><RotateCcw size={16} aria-hidden="true" /></button>
                <button type="button" className="help-icon" onClick={() => setOpen(false)} aria-label="Close help"><X size={18} aria-hidden="true" /></button>
              </div>
            </header>
            <div className="help-log" aria-live="polite">
              {turns.map((t) => (
                <article key={t.id} className={`help-turn ${t.role}`}>
                  {t.title && <h3>{t.title}</h3>}
                  <p>{t.text}</p>
                  {t.rows && t.rows.length > 0 && <dl>{t.rows.slice(0, 8).map((r) => <div key={r.label}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>}
                  {t.note && <small>{t.note}</small>}
                </article>
              ))}
              {busy && <article className="help-turn bot thinking" aria-label="Thinking"><p>Thinking...</p></article>}
              <div ref={end} />
            </div>
            {chips.length > 0 && (
              <div className="help-chips">
                {chips.slice(0, 5).map((c) => <button key={c} type="button" onClick={() => void send(c)} disabled={busy}>{c}</button>)}
              </div>
            )}
            <form className="help-form" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
              <input ref={box} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. How do I split a bill?" aria-label="Your question" maxLength={300} />
              <button type="submit" disabled={busy || !text.trim()} aria-label="Send"><Send size={16} aria-hidden="true" /></button>
            </form>
          </section>
        </div>
      )}
    </>
  );
}
