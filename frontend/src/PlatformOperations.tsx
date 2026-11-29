import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { money } from "./money";

/** Super Admin > Operations: support requests, installation / training jobs, and the health of customers' payment connections. */

const card: React.CSSProperties = { background: "#fff", border: "1px solid #dfe7e1", borderRadius: 12, padding: 16 };
const input: React.CSSProperties = { padding: "8px 10px", border: "1px solid #cfd9d2", borderRadius: 8, fontSize: 14, width: "100%", boxSizing: "border-box", fontFamily: "inherit" };
const primary: React.CSSProperties = { padding: "9px 14px", border: 0, borderRadius: 8, background: "#176b4d", color: "#fff", fontWeight: 700, cursor: "pointer" };
const small: React.CSSProperties = { padding: "5px 9px", border: "1px solid #cfd9d2", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 12 };
const th: React.CSSProperties = { padding: "8px 12px", textAlign: "left", whiteSpace: "nowrap" };
const td: React.CSSProperties = { padding: "8px 12px", verticalAlign: "top" };
const msg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
const stamp = (v: string | null) => (v ? new Date(v).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" }) : "-");

const TSTATUS: Record<string, string> = { open: "Open", in_progress: "In progress", waiting_customer: "Waiting for customer", resolved: "Resolved", closed: "Closed" };
const KIND: Record<string, string> = { installation: "Installation", training: "Training", data_import: "Data import", other: "Other" };
const JSTATUS: Record<string, string> = { requested: "Requested", scheduled: "Scheduled", done: "Done", cancelled: "Cancelled" };

type Ticket = { id: string; subject: string; category: string; priority: string; status: string; business: string; lastMessageAt: string; messages?: { from: string; name: string; body: string; at: string }[] };
type Job = { id: string; businessName: string; businessId: string | null; kind: string; status: string; scheduledFor: string | null; completedAt: string | null; fee: number; assignedTo: string | null; notes: string | null };
type Health = { business: string; provider: string; environment: string; enabled: boolean; test: string; testedAt: string | null; testMessage: string | null; last7Days: { paid: number; problems: number; waiting: number }; attention: boolean };

function Tickets({ token }: { token: string }) {
  const [filter, setFilter] = useState("active");
  const [list, setList] = useState<Ticket[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [open, setOpen] = useState<Ticket | null>(null);
  const [reply, setReply] = useState("");
  const [status, setStatus] = useState("waiting_customer");
  const [error, setError] = useState(""); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { const r = (await apiRequest<{ tickets: Ticket[]; counts: Record<string, number> }>(`/platform/tickets?status=${filter}`, { token })).data; setList(r?.tickets ?? []); setCounts(r?.counts ?? {}); } catch (e) { setError(msg(e)); } }, [token, filter]);
  useEffect(() => { void load(); }, [load]);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(""); setNote(""); try { await fn(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  const view = (id: string) => run(async () => { setOpen((await apiRequest<Ticket>(`/platform/tickets/${id}`, { token })).data ?? null); setReply(""); setStatus("waiting_customer"); });
  const send = () => open && run(async () => { const r = (await apiRequest<Ticket & { emailed: boolean }>(`/platform/tickets/${open.id}/reply`, { method: "POST", token, body: { message: reply, status } })).data; setOpen(r ?? null); setReply(""); setNote(r?.emailed ? "Reply sent and e-mailed to the owner." : "Reply saved. The owner will see it in their app (e-mail is not set up, or could not be sent)."); await load(); });
  const change = (body: object) => open && run(async () => { setOpen((await apiRequest<Ticket>(`/platform/tickets/${open.id}`, { method: "PUT", token, body })).data ?? null); await load(); });
  const active = (counts.open ?? 0) + (counts.in_progress ?? 0) + (counts.waiting_customer ?? 0);
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        {[["active", `Needs attention (${active})`], ["resolved", "Resolved"], ["closed", "Closed"], ["", "All"]].map(([k, l]) => <button key={k} style={{ ...small, ...(filter === k ? { background: "#176b4d", color: "#fff" } : {}) }} onClick={() => { setFilter(k!); setOpen(null); }}>{l}</button>)}
      </div>
      {error && <p role="alert" style={{ margin: 0, color: "#b3412f" }}>{error}</p>}
      {note && <p role="status" style={{ margin: 0, color: "#176b4d" }}>{note}</p>}
      <div style={{ ...card, padding: 0, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead><tr><th style={th}>Business</th><th style={th}>Subject</th><th style={th}>Priority</th><th style={th}>Status</th><th style={th}>Last activity</th><th style={th} /></tr></thead>
          <tbody>
            {list.map((t) => <tr key={t.id} style={{ borderTop: "1px solid #e8eee9" }}><td style={td}>{t.business}</td><td style={td}>{t.subject}</td><td style={td}>{t.priority === "high" ? <strong style={{ color: "#b3412f" }}>High</strong> : t.priority === "low" ? "Low" : "Normal"}</td><td style={td}>{TSTATUS[t.status] ?? t.status}</td><td style={{ ...td, whiteSpace: "nowrap" }}>{stamp(t.lastMessageAt)}</td><td style={td}><button style={small} onClick={() => void view(t.id)}>Open</button></td></tr>)}
            {list.length === 0 && <tr><td colSpan={6} style={{ ...td, color: "#6b7a70" }}>No requests here.</td></tr>}
          </tbody>
        </table>
      </div>
      {open && (
        <div style={{ ...card, display: "grid", gap: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <strong>{open.business}: {open.subject}</strong>
            <span style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
              Priority <select style={{ ...input, width: "auto" }} value={open.priority} onChange={(e) => void change({ priority: e.target.value })}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select>
              Status <select style={{ ...input, width: "auto" }} value={open.status} onChange={(e) => void change({ status: e.target.value })}>{Object.entries(TSTATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            </span>
          </div>
          {open.messages?.map((m, i) => <div key={i} style={{ padding: "8px 10px", borderRadius: 8, background: m.from === "platform" ? "#f4f8f5" : "#fff8e8", border: "1px solid #e8eee9" }}><div style={{ fontSize: 12, color: "#52625a" }}>{m.from === "platform" ? `${m.name} (nexaPOS)` : m.name} · {stamp(m.at)}</div><div style={{ whiteSpace: "pre-wrap", fontSize: 14 }}>{m.body}</div></div>)}
          <textarea aria-label="Reply" style={{ ...input, minHeight: 90 }} maxLength={4000} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Write your reply to the owner" />
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <label style={{ fontSize: 12 }}>After sending, set status to <select style={{ ...input, width: "auto" }} value={status} onChange={(e) => setStatus(e.target.value)}><option value="waiting_customer">Waiting for customer</option><option value="in_progress">In progress</option><option value="resolved">Resolved</option><option value="closed">Closed</option></select></label>
            <button style={primary} disabled={busy || !reply.trim()} onClick={() => void send()}>Send reply</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Jobs({ token }: { token: string }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [show, setShow] = useState("open");
  const [form, setForm] = useState({ businessName: "", kind: "installation", scheduledFor: "", fee: "", assignedTo: "", notes: "" });
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setJobs((await apiRequest<Job[]>(`/platform/service-jobs?status=${show}`, { token })).data ?? []); } catch (e) { setError(msg(e)); } }, [token, show]);
  useEffect(() => { void load(); }, [load]);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(""); try { await fn(); await load(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  const add = () => run(async () => { await apiRequest("/platform/service-jobs", { method: "POST", token, body: { ...form, scheduledFor: form.scheduledFor ? new Date(form.scheduledFor).toISOString() : undefined, fee: form.fee === "" ? undefined : Number(form.fee) } }); setForm({ businessName: "", kind: "installation", scheduledFor: "", fee: "", assignedTo: "", notes: "" }); });
  const set = (id: string, body: object) => run(async () => { await apiRequest(`/platform/service-jobs/${id}`, { method: "PUT", token, body }); });
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ ...card, display: "grid", gap: 8 }}>
        <strong style={{ fontSize: 14 }}>Add a job</strong>
        <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
          <label style={{ fontSize: 12, display: "grid", gap: 4 }}>Customer or business name<input style={input} value={form.businessName} onChange={(e) => setForm({ ...form, businessName: e.target.value })} /></label>
          <label style={{ fontSize: 12, display: "grid", gap: 4 }}>Kind<select style={input} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label style={{ fontSize: 12, display: "grid", gap: 4 }}>Date and time (optional)<input style={input} type="datetime-local" value={form.scheduledFor} onChange={(e) => setForm({ ...form, scheduledFor: e.target.value })} /></label>
          <label style={{ fontSize: 12, display: "grid", gap: 4 }}>Fee (KES)<input style={input} inputMode="decimal" value={form.fee} onChange={(e) => setForm({ ...form, fee: e.target.value.replace(/[^\d.]/g, "") })} /></label>
          <label style={{ fontSize: 12, display: "grid", gap: 4 }}>Assigned to<input style={input} value={form.assignedTo} onChange={(e) => setForm({ ...form, assignedTo: e.target.value })} /></label>
        </div>
        <label style={{ fontSize: 12, display: "grid", gap: 4 }}>Notes<input style={input} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
        <div><button style={primary} disabled={busy || !form.businessName.trim()} onClick={() => void add()}>Add job</button></div>
      </div>
      {error && <p role="alert" style={{ margin: 0, color: "#b3412f" }}>{error}</p>}
      <div style={{ display: "flex", gap: 6 }}>{[["open", "Open"], ["done", "Done"], ["cancelled", "Cancelled"], ["", "All"]].map(([k, l]) => <button key={k} style={{ ...small, ...(show === k ? { background: "#176b4d", color: "#fff" } : {}) }} onClick={() => setShow(k!)}>{l}</button>)}</div>
      <div style={{ ...card, padding: 0, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead><tr><th style={th}>Customer</th><th style={th}>Job</th><th style={th}>When</th><th style={th}>Fee</th><th style={th}>Assigned</th><th style={th}>Status</th><th style={th} /></tr></thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id} style={{ borderTop: "1px solid #e8eee9" }}>
                <td style={td}>{j.businessName}{j.businessId ? "" : <small style={{ color: "#6b7a70" }}> (not signed up)</small>}</td>
                <td style={td}>{KIND[j.kind] ?? j.kind}{j.notes && <div style={{ fontSize: 12, color: "#52625a" }}>{j.notes}</div>}</td>
                <td style={{ ...td, whiteSpace: "nowrap" }}>{j.status === "done" ? `Done ${stamp(j.completedAt)}` : stamp(j.scheduledFor)}</td>
                <td style={td}>{money(j.fee)}</td><td style={td}>{j.assignedTo ?? "-"}</td><td style={td}>{JSTATUS[j.status] ?? j.status}</td>
                <td style={{ ...td, whiteSpace: "nowrap" }}>{(j.status === "requested" || j.status === "scheduled") && <><button style={small} disabled={busy} onClick={() => void set(j.id, { status: "done" })}>Mark done</button> <button style={small} disabled={busy} onClick={() => { if (window.confirm("Cancel this job?")) void set(j.id, { status: "cancelled" }); }}>Cancel</button></>}</td>
              </tr>
            ))}
            {jobs.length === 0 && <tr><td colSpan={7} style={{ ...td, color: "#6b7a70" }}>No jobs here.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function HealthView({ token }: { token: string }) {
  const [rows, setRows] = useState<Health[] | null>(null); const [error, setError] = useState("");
  useEffect(() => { apiRequest<Health[]>("/platform/integration-health", { token }).then((r) => setRows(r.data ?? [])).catch((e) => setError(msg(e))); }, [token]);
  const TEST: Record<string, string> = { ok: "Test passed", failed: "Test failed", never: "Never tested", outdated: "Settings changed since the last test" };
  if (error) return <p role="alert" style={{ color: "#b3412f" }}>{error}</p>;
  if (!rows) return <p style={{ color: "#6b7a70" }}>Loading...</p>;
  return (
    <div style={{ ...card, padding: 0, overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead><tr><th style={th}>Business</th><th style={th}>Connection</th><th style={th}>Switched on</th><th style={th}>Last test</th><th style={th}>Last 7 days</th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} style={{ borderTop: "1px solid #e8eee9", background: r.attention ? "#fff8e8" : undefined }}>
              <td style={td}>{r.business}</td><td style={td}>{r.provider === "mpesa" ? "M-Pesa" : r.provider === "pesapal" ? "Pesapal" : r.provider} ({r.environment})</td><td style={td}>{r.enabled ? "Yes" : "No"}</td>
              <td style={td}>{TEST[r.test] ?? r.test}{r.testedAt && <small style={{ color: "#6b7a70" }}> {stamp(r.testedAt)}</small>}{r.test === "failed" && r.testMessage && <div style={{ fontSize: 12, color: "#b3412f" }}>{r.testMessage}</div>}</td>
              <td style={td}>{r.last7Days.paid} paid{r.last7Days.problems > 0 && <strong style={{ color: "#b3412f" }}>, {r.last7Days.problems} failed or unconfirmed</strong>}{r.last7Days.waiting > 0 && `, ${r.last7Days.waiting} waiting`}</td>
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={5} style={{ ...td, color: "#6b7a70" }}>No business has set up a payment connection yet.</td></tr>}
        </tbody>
      </table>
      <p style={{ margin: 0, padding: "10px 12px", fontSize: 12, color: "#6b7a70" }}>Highlighted rows are switched on but need a look: the connection was not tested (or the test is out of date), or recent payments failed. Keys and secrets are never shown here.</p>
    </div>
  );
}

export function OperationsTab({ token }: { token: string }) {
  const [part, setPart] = useState<"tickets" | "jobs" | "health">("tickets");
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {([["tickets", "Support requests"], ["jobs", "Installation and training"], ["health", "Payment connections"]] as const).map(([k, l]) => <button key={k} style={{ ...small, padding: "8px 12px", ...(part === k ? { background: "#14382a", color: "#fff" } : {}) }} onClick={() => setPart(k)}>{l}</button>)}
      </div>
      {part === "tickets" ? <Tickets token={token} /> : part === "jobs" ? <Jobs token={token} /> : <HealthView token={token} />}
    </div>
  );
}
