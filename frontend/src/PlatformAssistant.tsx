import { useEffect, useRef, useState } from "react";
import { Mic, Send, Sparkles, Volume2, VolumeX } from "lucide-react";
import { apiRequest } from "./api/client";

/** The platform owner's assistant inside the web console: ask for any report, or tell it what to do. It asks before it changes anything. */
type Chat = { who: "me" | "ai"; text: string; pending?: string; strict?: boolean };
type Reply = { speech: string; pending?: string; strict?: boolean; ai: boolean };
type SR = { lang: string; interimResults: boolean; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null; start(): void; stop(): void };
const SpeechRec = (): (new () => SR) | null => { const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR }; return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null; };
const PROMPTS = ["How is the platform doing?", "Any businesses waiting for approval?", "Revenue this month", "Open support tickets", "Payments waiting for me"];

export default function PlatformAssistant({ token, onAction }: { token: string; onAction: () => void }) {
  const [chat, setChat] = useState<Chat[]>([]);
  const [say, setSay] = useState("");
  const [thinking, setThinking] = useState(false);
  const [lang, setLang] = useState<"en" | "sw">(() => { try { return localStorage.getItem("nl_lang") === "sw" ? "sw" : "en"; } catch { return "en"; } });
  const [speak, setSpeak] = useState(() => { try { return localStorage.getItem("nl_speak") === "1"; } catch { return false; } });
  const [listening, setListening] = useState(false);
  const rec = useRef<SR | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const canListen = SpeechRec() !== null;

  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [chat, thinking]);
  useEffect(() => { try { localStorage.setItem("nl_lang", lang); localStorage.setItem("nl_speak", speak ? "1" : "0"); } catch { /* ignore */ } }, [lang, speak]);
  useEffect(() => () => { window.speechSynthesis?.cancel(); rec.current?.stop(); }, []);

  async function ask(text: string) {
    const question = text.trim(); if (!question || thinking) return;
    window.speechSynthesis?.cancel();
    setChat((c) => [...c, { who: "me", text: question }]); setSay(""); setThinking(true);
    try {
      const r = await apiRequest<Reply>("/platform/assistant/ask", { method: "POST", token, body: { question, lang } });
      const d = r.data;
      if (d) {
        setChat((c) => [...c.map((m) => ({ ...m, pending: undefined })), { who: "ai", text: d.speech, pending: d.pending, strict: d.strict }]);
        if (speak && "speechSynthesis" in window) { const u = new SpeechSynthesisUtterance(d.speech); u.lang = lang === "sw" ? "sw-KE" : "en-KE"; window.speechSynthesis.speak(u); }
        if (!d.pending) onAction();
      }
    } catch (e) { setChat((c) => [...c, { who: "ai", text: e instanceof Error ? e.message : "Something went wrong." }]); } finally { setThinking(false); }
  }
  function listen() {
    if (listening) { rec.current?.stop(); return; }
    const Rec = SpeechRec(); if (!Rec) return;
    const r = new Rec(); rec.current = r;
    r.lang = lang === "sw" ? "sw-KE" : "en-KE"; r.interimResults = false;
    r.onresult = (e) => { const said = e.results[0]?.[0]?.transcript ?? ""; if (said) void ask(said); };
    r.onend = () => setListening(false); r.onerror = () => setListening(false);
    setListening(true); window.speechSynthesis?.cancel(); r.start();
  }

  return (
    <section className="pa-chat">
      <div className="pa-chat-bar">
        <span><Sparkles size={16} /> Assistant</span>
        <span className="pa-chat-tools">
          <button type="button" className="pa-pill" onClick={() => setLang(lang === "en" ? "sw" : "en")}>{lang === "en" ? "English" : "Kiswahili"}</button>
          <button type="button" className="pa-pill" onClick={() => { setSpeak(!speak); window.speechSynthesis?.cancel(); }} aria-label={speak ? "Mute replies" : "Speak replies"}>{speak ? <Volume2 size={15} /> : <VolumeX size={15} />} {speak ? "Voice on" : "Voice off"}</button>
        </span>
      </div>
      <div className="pa-msgs">
        {chat.length === 0 && (
          <div className="pa-chat-start"><Sparkles size={30} /><h3>What would you like to know?</h3>
            <p>Ask for any report, or tell it what to do, like "approve Zuri Hotel". It asks you to confirm before it changes anything.</p>
            <div className="pa-chips">{PROMPTS.map((p) => <button key={p} type="button" onClick={() => void ask(p)}>{p}</button>)}</div></div>)}
        {chat.map((m, i) => (
          <div key={i} className={`pa-msg ${m.who}`}>
            <p>{m.text}</p>
            {m.pending && i === chat.length - 1 && !thinking && (
              <div className="pa-confirm">
                <button type="button" className="pa-yes" onClick={() => void ask(m.strict ? "confirm" : "yes")}>{m.strict ? "Confirm" : "Yes, do it"}</button>
                <button type="button" className="pa-no" onClick={() => void ask("no")}>Cancel</button>
              </div>)}
          </div>))}
        {thinking && <div className="pa-msg ai"><p className="pa-typing"><i /><i /><i /></p></div>}
        <div ref={end} />
      </div>
      <form className="pa-compose" onSubmit={(e) => { e.preventDefault(); void ask(say); }}>
        {canListen && <button type="button" className={listening ? "pa-mic on" : "pa-mic"} onClick={listen} aria-label={listening ? "Stop listening" : "Speak"}><Mic size={18} /></button>}
        <input value={say} onChange={(e) => setSay(e.target.value)} placeholder={listening ? "Listening…" : "Type a question or command"} aria-label="Message" />
        <button className="pa-send" disabled={!say.trim() || thinking} aria-label="Send"><Send size={17} /></button>
      </form>
    </section>
  );
}
