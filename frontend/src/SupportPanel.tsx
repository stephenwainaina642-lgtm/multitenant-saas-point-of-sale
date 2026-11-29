import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { isBusinessOwner } from "./permissions";

/** Settings > Help: the owner asks the nexaPOS team for help and reads the replies. Works even when a subscription has run out. */

type Ticket = { id: string; subject: string; category: string; status: string; customerUnread: boolean; lastMessageAt: string; messages?: { from: string; name: string; body: string; at: string }[] };
const STATUS: Record<string, string> = { open: "Waiting for us", in_progress: "We are working on it", waiting_customer: "Waiting for you", resolved: "Resolved", closed: "Closed" };
const CATEGORY: Record<string, string> = { billing: "Billing and payments", technical: "Something is not working", training: "Help using nexaPOS", other: "Something else" };
const stamp = (v: string) => new Date(v).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" });
const creds = () => { try { return { token: sessionStorage.getItem("pos_token") ?? "", businessId: sessionStorage.getItem("pos_business_id") ?? "" }; } catch { return { token: "", businessId: "" }; } };
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again.");
const box: React.CSSProperties = { padding: "9px 11px", border: "1px solid #cfd9d2", borderRadius: 8, fontSize: 14, width: "100%", boxSizing: "border-box", fontFamily: "inherit" };
const btn: React.CSSProperties = { padding: "9px 14px", border: 0, borderRadius: 8, background: "#176b4d", color: "#fff", fontWeight: 700, cursor: "pointer" };
const ghost: React.CSSProperties = { padding: "7px 11px", border: "1px solid #cfd9d2", borderRadius: 8, background: "#fff", cursor: "pointer", fontSize: 13 };

export function SupportPanel() {
  const owner = isBusinessOwner();
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [open, setOpen] = useState<Ticket | null>(null);
  const [form, setForm] = useState({ subject: "", category: "technical", message: "" });
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [composing, setComposing] = useState(false);

  const load = useCallback(async () => {
    const c = creds(); if (!c.businessId) return;
    try { setTickets((await apiRequest<{ tickets: Ticket[] }>("/support/tickets", c)).data?.tickets ?? []); } catch { setTickets([]); }
  }, []);
  useEffect(() => { if (owner) void load(); }, [owner, load]);
  if (!owner || tickets === null) return null;

  const call = async (fn: () => Promise<void>) => { setBusy(true); setError(""); try { await fn(); } catch (e) { setError(errText(e)); } finally { setBusy(false); } };
  const view = (id: string) => call(async () => { setOpen((await apiRequest<Ticket>(`/support/tickets/${id}`, creds())).data ?? null); await load(); });
  const create = () => call(async () => {
    const t = (await apiRequest<Ticket>("/support/tickets", { ...creds(), method: "POST", body: form })).data;
    setForm({ subject: "", category: "technical", message: "" }); setComposing(false); await load(); if (t) await view(t.id);
  });
  const send = () => open && call(async () => { setOpen((await apiRequest<Ticket>(`/support/tickets/${open.id}/reply`, { ...creds(), method: "POST", body: { message: reply } })).data ?? null); setReply(""); await load(); });
  const close = () => open && call(async () => { setOpen((await apiRequest<Ticket>(`/support/tickets/${open.id}/close`, { ...creds(), method: "POST", body: {} })).data ?? null); await load(); });

  return (
    <section className="settings-workspace" aria-label="Help and support" style={{ background: "#fff", border: "1px solid #dfe7e1", borderRadius: 12, padding: 16, display: "grid", gap: 10, maxWidth: 720, margin: "16px 0" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>Help and support</h3>
        {!composing && !open && <button style={btn} onClick={() => setComposing(true)}>Ask for help</button>}
      </div>
      {error && <p role="alert" style={{ margin: 0, color: "#b3412f", fontSize: 14 }}>{error}</p>}

      {composing && (
        <div style={{ display: "grid", gap: 8 }}>
          <label style={{ display: "grid", gap: 4, fontSize: 13 }}>What is it about?
            <select style={box} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </label>
          <label style={{ display: "grid", gap: 4, fontSize: 13 }}>Short title<input style={box} maxLength={200} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder="For example: receipt printer does not print" /></label>
          <label style={{ display: "grid", gap: 4, fontSize: 13 }}>Tell us what happened<textarea style={{ ...box, minHeight: 110 }} maxLength={4000} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} /></label>
          <small style={{ color: "#6b7a70" }}>Please do not send passwords or card details.</small>
          <div style={{ display: "flex", gap: 8 }}><button style={btn} disabled={busy || form.subject.trim().length < 3 || !form.message.trim()} onClick={() => void create()}>{busy ? "Sending..." : "Send"}</button><button style={ghost} onClick={() => setComposing(false)}>Cancel</button></div>
        </div>
      )}

      {open ? (
        <div style={{ display: "grid", gap: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}><strong>{open.subject}</strong><span style={{ fontSize: 13, color: "#52625a" }}>{STATUS[open.status] ?? open.status}</span></div>
          {open.messages?.map((m, i) => (
            <div key={i} style={{ padding: "8px 10px", borderRadius: 8, background: m.from === "platform" ? "#f4f8f5" : "#f7f7f5", border: "1px solid #e8eee9" }}>
              <div style={{ fontSize: 12, color: "#52625a" }}>{m.from === "platform" ? "nexaPOS support" : "You"} · {stamp(m.at)}</div>
              <div style={{ whiteSpace: "pre-wrap", fontSize: 14 }}>{m.body}</div>
            </div>
          ))}
          <textarea aria-label="Your reply" style={{ ...box, minHeight: 80 }} maxLength={4000} value={reply} onChange={(e) => setReply(e.target.value)} placeholder={open.status === "closed" ? "Write here to open this request again" : "Write your reply"} />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button style={btn} disabled={busy || !reply.trim()} onClick={() => void send()}>Send reply</button>
            {open.status !== "closed" && <button style={ghost} disabled={busy} onClick={() => void close()}>Mark as solved</button>}
            <button style={ghost} onClick={() => setOpen(null)}>Back to my requests</button>
          </div>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 6 }}>
          {tickets.length === 0 && !composing && <p style={{ margin: 0, fontSize: 14, color: "#52625a" }}>You have not asked for help yet. If something is not working, or you need training, press Ask for help.</p>}
          {tickets.map((t) => (
            <button key={t.id} onClick={() => void view(t.id)} style={{ ...ghost, textAlign: "left", display: "flex", justifyContent: "space-between", gap: 8, padding: "10px 12px" }}>
              <span><strong>{t.subject}</strong>{t.customerUnread && <span style={{ color: "#b3412f", fontWeight: 700 }}> · New reply</span>}</span>
              <span style={{ fontSize: 12, color: "#52625a", whiteSpace: "nowrap" }}>{STATUS[t.status] ?? t.status}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
