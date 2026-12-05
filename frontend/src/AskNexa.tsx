import { Mic, MicOff, Send, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { apiRequest } from "./api/client";

type Answer = { intent: string; title: string; answer: string; rows?: { label: string; value: string }[]; suggestions?: string[] };
type Recognition = { start: () => void; stop: () => void; lang: string; interimResults: boolean; maxAlternatives: number; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null };

const CHIPS = ["How much did I sell today?", "Top 5 products this week", "What is running low?", "Who owes me money?", "Profit this month", "Expenses this month"];

function speechCtor(): (new () => Recognition) | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Ask questions about the shop in plain words, typed or spoken, and get answers from its own numbers. */
export default function AskNexa() {
  const token = sessionStorage.getItem("pos_token") ?? "";
  const businessId = sessionStorage.getItem("pos_business_id") ?? "";
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [listening, setListening] = useState(false);
  const [aloud, setAloud] = useState(() => { try { return localStorage.getItem("nexa_read_aloud") === "1"; } catch { return false; } });
  const rec = useRef<Recognition | null>(null);
  const canListen = useRef(speechCtor() !== null).current;
  const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window;

  useEffect(() => () => { rec.current?.stop(); window.speechSynthesis?.cancel(); }, []);

  async function ask(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true); setError("");
    try {
      const r = await apiRequest<Answer>("/assistant/ask", { method: "POST", token, businessId, body: { question: q } } as never);
      setAnswer(r.data ?? null);
      if (aloud && canSpeak && r.data) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(r.data.answer.replace(/KSh\s?/g, "shillings "));
        u.lang = "en-KE";
        window.speechSynthesis.speak(u);
      }
    } catch (e) { setError(e instanceof Error ? e.message : "Could not get an answer."); } finally { setBusy(false); }
  }

  function listen() {
    const Ctor = speechCtor();
    if (!Ctor) return;
    if (listening) { rec.current?.stop(); return; }
    setError("");
    const r = new Ctor();
    r.lang = "en-KE";
    r.interimResults = false;
    r.maxAlternatives = 1;
    r.onresult = (e) => { const t = e.results[0]?.[0]?.transcript ?? ""; setText(t); void ask(t); };
    r.onerror = (e) => setError(e.error === "not-allowed" || e.error === "service-not-allowed" ? "Microphone permission was refused. Allow it for this site, or type the question." : e.error === "no-speech" ? "Did not hear anything. Try again." : "Voice did not work. Type the question instead.");
    r.onend = () => setListening(false);
    rec.current = r;
    setListening(true);
    r.start();
  }

  function toggleAloud() {
    const next = !aloud; setAloud(next);
    try { localStorage.setItem("nexa_read_aloud", next ? "1" : "0"); } catch { /* not saved */ }
    if (!next) window.speechSynthesis?.cancel();
  }

  return (
    <section className="panel" style={{ padding: 20, display: "grid", gap: 12 }} aria-label="Ask nexaPOS">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <div><h2 style={{ margin: 0 }}>Ask nexaPOS</h2><p style={{ margin: "2px 0 0", color: "#64746b", fontSize: 13 }}>Ask about your sales, stock or customers in plain words{canListen ? ", or tap the microphone" : ""}.</p></div>
        {canSpeak && <button type="button" className="button-secondary" onClick={toggleAloud} aria-pressed={aloud} aria-label={aloud ? "Stop reading answers aloud" : "Read answers aloud"} title={aloud ? "Reading answers aloud" : "Read answers aloud"}>{aloud ? <Volume2 size={16} aria-hidden="true" /> : <VolumeX size={16} aria-hidden="true" />}</button>}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void ask(text); }} style={{ display: "flex", gap: 8 }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={listening ? "Listening..." : "e.g. How much did I sell yesterday?"} aria-label="Your question" maxLength={300} style={{ flex: 1, minWidth: 0 }} />
        {canListen && <button type="button" className={listening ? "button-primary" : "button-secondary"} onClick={listen} aria-pressed={listening} aria-label={listening ? "Stop listening" : "Ask by voice"}>{listening ? <MicOff size={16} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}</button>}
        <button type="submit" className="button-primary" disabled={busy || !text.trim()} aria-label="Ask"><Send size={16} aria-hidden="true" /></button>
      </form>
      {!answer && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {CHIPS.map((c) => <button key={c} type="button" className="button-secondary" style={{ minHeight: 32, fontSize: 12 }} onClick={() => { setText(c); void ask(c); }}>{c}</button>)}
        </div>
      )}
      {busy && <div aria-live="polite" style={{ color: "#64746b" }}>Looking...</div>}
      {error && <div role="alert" style={{ color: "#b42318" }}>{error}</div>}
      {answer && !busy && (
        <div aria-live="polite" style={{ borderTop: "1px solid #e6ece8", paddingTop: 12, display: "grid", gap: 8 }}>
          <strong>{answer.title}</strong>
          <div style={{ fontSize: 15 }}>{answer.answer}</div>
          {answer.rows && answer.rows.length > 0 && (
            <div style={{ display: "grid", gap: 4 }}>
              {answer.rows.map((r, i) => <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 14, padding: "4px 0", borderBottom: "1px dashed #eef1ee" }}><span>{r.label}</span><strong style={{ textAlign: "right" }}>{r.value}</strong></div>)}
            </div>
          )}
          {answer.suggestions && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {answer.suggestions.map((c) => <button key={c} type="button" className="button-secondary" style={{ minHeight: 32, fontSize: 12 }} onClick={() => { setText(c); void ask(c); }}>{c}</button>)}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
