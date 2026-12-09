import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { MODULE_KEYS, MODULE_LABEL } from "./platformModules";

/** Super Admin > Licences: licence files for local (offline) installs, tied to one computer each. */

type Lic = { id: string; customer: string; plan: string | null; kind: string; status: string; deviceId: string; deviceLabel: string | null; modules: string[]; strictModules?: boolean; limits: { employees: number | null; branches: number | null; terminals: number | null }; termEndsAt: string | null; maintenanceUntil: string | null; offlineDays: number; lastCheckInAt: string | null; checkInCount: number; revokeReason: string | null };
type File = { payload: string; signature: string };
type Plan = { id: string; name: string; archived: boolean; isActive: boolean; modules?: string[]; maxEmployees?: number | null; maxBranches?: number | null };
type Signing = { configured: boolean; publicKey: string | null };

const card: React.CSSProperties = { background: "#fff", border: "1px solid #dfe7e1", borderRadius: 12, padding: 16 };
const input: React.CSSProperties = { padding: "8px 10px", border: "1px solid #cfd9d2", borderRadius: 8, fontSize: 14, width: "100%", boxSizing: "border-box", fontFamily: "inherit" };
const primary: React.CSSProperties = { padding: "9px 14px", border: 0, borderRadius: 8, background: "#176b4d", color: "#fff", fontWeight: 700, cursor: "pointer" };
const small: React.CSSProperties = { padding: "5px 9px", border: "1px solid #cfd9d2", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 12 };
const th: React.CSSProperties = { padding: "8px 12px", textAlign: "left", whiteSpace: "nowrap" };
const td: React.CSSProperties = { padding: "8px 12px", verticalAlign: "top" };
const lab: React.CSSProperties = { display: "grid", gap: 4, fontSize: 12, color: "#52625a" };
const msg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
const day = (v: string | null) => (v ? new Date(v).toLocaleDateString("en-KE", { day: "2-digit", month: "short", year: "numeric" }) : "-");
const stamp = (v: string | null) => (v ? new Date(v).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" }) : "never");
const lim = (n: number | null) => (n == null ? "no limit" : String(n));

function saveFile(file: File, customer: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
  const a = document.createElement("a"); a.href = url; a.download = `nexaPOS-licence-${customer.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "customer"}.nexalicence`; a.click(); URL.revokeObjectURL(url);
}

type Diff = { id: string; entity: string; recordId: string; reason: string; shopValues: unknown; cloudValues: unknown; status: string; at: string };
type SyncInfo = { linked: false; licenceStatus: string } | { linked: true; licenceStatus: string; status: string; business: string; businessId: string; installId: string | null; lastPushAt: string | null; lastOkAt: string | null; lastError: string | null; recordsReceived: number; since: string; differences: Diff[] };
type Candidate = { id: string; name: string; createdAt: string };

/** One shop's cloud copy: connect it to a fresh business, hand over the token, watch progress, review differences. */
function CloudCopy({ token, licence, onClose }: { token: string; licence: Lic; onClose: () => void }) {
  const [info, setInfo] = useState<SyncInfo | null>(null);
  const [cands, setCands] = useState<Candidate[]>([]);
  const [pick, setPick] = useState("");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const base = `/platform/licences/${licence.id}/sync`;
  const load = useCallback(async () => {
    try {
      const r = await apiRequest<SyncInfo>(base, { token }); setInfo(r.data ?? null);
      if (r.data && !r.data.linked) setCands((await apiRequest<Candidate[]>("/platform/sync-candidates", { token })).data ?? []);
    } catch (e) { setError(msg(e)); }
  }, [base, token]);
  useEffect(() => { void load(); }, [load]);
  const act = async (fn: () => Promise<void>) => { setBusy(true); setError(""); try { await fn(); await load(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  const link = () => act(async () => { const r = await apiRequest<{ token: string }>(base, { method: "POST", token, body: { businessId: pick } }); setSecret(r.data?.token ?? ""); });
  const reset = () => { if (window.confirm("Make a new token? The shop's current token stops working at once, and the shop must paste the new one.")) void act(async () => { const r = await apiRequest<{ token: string }>(`${base}/token`, { method: "POST", token, body: {} }); setSecret(r.data?.token ?? ""); }); };
  const stop = () => { if (window.confirm("Stop the cloud copy for this shop? Records already in the cloud are kept.")) void act(async () => { await apiRequest(`${base}/stop`, { method: "POST", token, body: {} }); setSecret(""); }); };
  const reviewed = (d: Diff) => act(async () => { await apiRequest(`${base}/differences/${d.id}/resolve`, { method: "POST", token, body: {} }); });

  return (
    <div style={{ ...card, display: "grid", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><strong style={{ fontSize: 14 }}>Cloud copy: {licence.customer}</strong><button style={small} onClick={onClose}>Close</button></div>
      {!info ? <span style={{ color: "#6b7a70" }}>{error || "Loading..."}</span> : !info.linked ? (
        <>
          <span style={{ fontSize: 13 }}>Keeps a copy of this shop's sales, stock and reports in the cloud, readable from a phone. Choose the shop owner's cloud account (made through the normal invite). It must have no products or sales yet.</span>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <select style={{ ...input, width: "auto", minWidth: 240 }} value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose the cloud business</option>{cands.map((c) => <option key={c.id} value={c.id}>{c.name} (created {day(c.createdAt)})</option>)}</select>
            <button style={primary} disabled={busy || !pick} onClick={() => void link()}>Connect and make token</button>
          </div>
          {cands.length === 0 && <span style={{ fontSize: 12, color: "#6b7a70" }}>No fresh business is available. Invite the shop owner first, then come back.</span>}
        </>
      ) : (
        <>
          <div style={{ fontSize: 13, display: "grid", gap: 3 }}>
            <span>Cloud business: <strong>{info.business}</strong> · {info.status === "active" ? "Active" : <span style={{ color: "#b3412f" }}>Stopped</span>}</span>
            <span>Last records received: {stamp(info.lastOkAt)} · {info.recordsReceived} records in total · {info.installId ? "shop computer connected" : "no computer connected yet"}</span>
            {info.lastError && <span style={{ color: "#b3412f" }}>Last problem: {info.lastError}</span>}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button style={small} disabled={busy} onClick={reset}>New token</button>
            {info.status === "active" && <button style={small} disabled={busy} onClick={stop}>Stop cloud copy</button>}
          </div>
          <div style={{ display: "grid", gap: 6 }}>
            <strong style={{ fontSize: 13 }}>Differences to review ({info.differences.filter((d) => d.status === "open").length} open)</strong>
            {info.differences.length === 0 && <span style={{ fontSize: 12, color: "#6b7a70" }}>None. When the shop sends figures that differ from what the cloud already holds, the cloud keeps its copy and lists it here.</span>}
            {info.differences.map((d) => (
              <div key={d.id} style={{ border: "1px solid #e8eee9", borderRadius: 8, padding: 8, fontSize: 12, display: "grid", gap: 4, opacity: d.status === "resolved" ? 0.6 : 1 }}>
                <span><strong>{d.entity}</strong> · {stamp(d.at)} · {d.reason}</span>
                <code style={{ wordBreak: "break-all" }}>Shop sent: {JSON.stringify(d.shopValues)}</code>
                <code style={{ wordBreak: "break-all" }}>Cloud keeps: {JSON.stringify(d.cloudValues)}</code>
                {d.status === "open" ? <div><button style={small} disabled={busy} onClick={() => void reviewed(d)}>Mark as reviewed</button></div> : <span>Reviewed</span>}
              </div>
            ))}
          </div>
        </>
      )}
      {secret && (
        <div style={{ background: "#fff8e8", border: "1px solid #ecd9a8", borderRadius: 8, padding: 10, display: "grid", gap: 6 }}>
          <strong style={{ fontSize: 13 }}>Give this token to the shop owner. It is shown only now.</strong>
          <code style={{ wordBreak: "break-all", fontSize: 12 }}>{secret}</code>
          <span style={{ fontSize: 12 }}>They paste it in the app under Settings, then Cloud copy. If it is lost, make a new one.</span>
          <div><button style={small} onClick={() => void navigator.clipboard?.writeText(secret)}>Copy token</button></div>
        </div>
      )}
      {error && <p role="alert" style={{ margin: 0, color: "#b3412f", fontSize: 13 }}>{error}</p>}
    </div>
  );
}

const modulesText = (l: { modules: string[] }) => (l.modules.length === 0 ? "Everything" : l.modules.map((m) => MODULE_LABEL[m] ?? m).join(", "));

/** "Everything" or "Only the modules I tick": what a licence gives the customer. Nothing ticked is not allowed, because an empty list means everything. */
function ModulePicker({ restrict, modules, onChange }: { restrict: boolean; modules: string[]; onChange: (restrict: boolean, modules: string[]) => void }) {
  return (
    <fieldset style={{ border: "1px solid #dfe7e1", borderRadius: 8, padding: 10, display: "grid", gap: 6, margin: 0 }}>
      <legend style={{ fontSize: 12, color: "#52625a", padding: "0 4px" }}>What this licence includes</legend>
      <label style={{ fontSize: 13 }}><input type="radio" checked={!restrict} onChange={() => onChange(false, [])} /> Everything (all features, now and later)</label>
      <label style={{ fontSize: 13 }}><input type="radio" checked={restrict} onChange={() => onChange(true, modules.length ? modules : ["purchasing"])} /> Only the modules I tick</label>
      {restrict && (
        <>
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" style={small} onClick={() => onChange(true, MODULE_KEYS)}>Tick all</button>
            <button type="button" style={small} onClick={() => onChange(true, [])}>Untick all</button>
            <span style={{ fontSize: 12, color: "#52625a", alignSelf: "center" }}>{modules.length} of {MODULE_KEYS.length} chosen. Sales, products, stock, customers, reports and settings are always included.</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 2 }}>
            {MODULE_KEYS.map((m) => (
              <label key={m} style={{ fontSize: 13 }}><input type="checkbox" checked={modules.includes(m)} onChange={(e) => onChange(true, e.target.checked ? [...modules, m] : modules.filter((x) => x !== m))} /> {MODULE_LABEL[m]}</label>
            ))}
          </div>
          {modules.length === 0 && <span role="alert" style={{ fontSize: 12, color: "#b3412f" }}>Tick at least one module, or choose Everything.</span>}
        </>
      )}
    </fieldset>
  );
}

export function LicencesTab({ token }: { token: string }) {
  const [signing, setSigning] = useState<Signing | null>(null);
  const [rows, setRows] = useState<Lic[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const blank = { customerName: "", planId: "", kind: "perpetual", deviceId: "", deviceLabel: "", maxTerminals: "", termEndsAt: "", maintenanceUntil: "", offlineDays: "30", maxEmployees: "", maxBranches: "" };
  const [form, setForm] = useState(blank);
  const [pickMods, setPickMods] = useState<{ restrict: boolean; modules: string[] }>({ restrict: false, modules: [] });
  const [cloud, setCloud] = useState<Lic | null>(null);
  const [edit, setEdit] = useState<{ id: string; customer: string; maxTerminals: string; maintenanceUntil: string; maxEmployees: string; maxBranches: string; restrict: boolean; modules: string[]; orig: string } | null>(null);
  const [error, setError] = useState(""); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [s, l, p] = await Promise.all([apiRequest<Signing>("/platform/licence-signing", { token }), apiRequest<Lic[]>("/platform/licences", { token }), apiRequest<Plan[]>("/platform/plans", { token })]);
      setSigning(s.data ?? null); setRows(l.data ?? []); setPlans((p.data ?? []).filter((x) => !x.archived && x.isActive));
    } catch (e) { setError(msg(e)); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(""); setNote(""); try { await fn(); await load(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };

  const issue = () => run(async () => {
    const body = { ...form, planId: form.planId || undefined, deviceLabel: form.deviceLabel || undefined, maxTerminals: form.maxTerminals === "" ? undefined : Number(form.maxTerminals), termEndsAt: form.kind === "term" && form.termEndsAt ? new Date(form.termEndsAt).toISOString() : undefined, maintenanceUntil: form.maintenanceUntil ? new Date(form.maintenanceUntil).toISOString() : undefined, offlineDays: Number(form.offlineDays), modules: pickMods.restrict ? pickMods.modules : [], maxEmployees: form.maxEmployees === "" ? undefined : Number(form.maxEmployees), maxBranches: form.maxBranches === "" ? undefined : Number(form.maxBranches) };
    const r = (await apiRequest<{ licence: Lic; file: File }>("/platform/licences", { method: "POST", token, body })).data;
    if (r) { saveFile(r.file, r.licence.customer); setNote(`Licence issued for ${r.licence.customer}. The file was downloaded: send it to the customer to import in their installer.`); }
    setForm(blank); setPickMods({ restrict: false, modules: [] });
  });
  const download = (l: Lic) => run(async () => { const r = (await apiRequest<{ file: File }>(`/platform/licences/${l.id}/file`, { token })).data; if (r) { saveFile(r.file, l.customer); setNote("A fresh licence file was downloaded."); } });
  const revoke = (l: Lic) => { const reason = window.prompt(`Revoke the licence of ${l.customer}? A connected install is told on its next check. Type the reason:`); if (reason) void run(async () => { await apiRequest(`/platform/licences/${l.id}/revoke`, { method: "POST", token, body: { reason } }); setNote("Licence revoked."); }); };
  const rebind = (l: Lic) => {
    const deviceId = window.prompt("New device code, exactly as the customer's installer shows it:"); if (!deviceId) return;
    const reason = window.prompt("Why is the device changing? (kept in the history)"); if (!reason) return;
    void run(async () => { const r = (await apiRequest<{ file: File }>(`/platform/licences/${l.id}/rebind`, { method: "POST", token, body: { deviceId, reason } })).data; if (r) { saveFile(r.file, l.customer); setNote("Device changed. The new licence file was downloaded; the old computer will no longer pass the check."); } });
  };
  const saveEdit = () => edit && run(async () => {
    const body: Record<string, unknown> = {};
    body.maxTerminals = edit.maxTerminals === "" ? null : Number(edit.maxTerminals);
    if (edit.maintenanceUntil) body.maintenanceUntil = new Date(edit.maintenanceUntil).toISOString();
    body.maxEmployees = edit.maxEmployees === "" ? null : Number(edit.maxEmployees);
    body.maxBranches = edit.maxBranches === "" ? null : Number(edit.maxBranches);
    // Only when the modules were actually changed: sending them makes the licence strict, which would silently take the older features away.
    const chosen = edit.restrict ? edit.modules : [];
    if (JSON.stringify([...chosen].sort()) !== edit.orig) body.modules = chosen;
    const r = (await apiRequest<{ file: File }>(`/platform/licences/${edit.id}`, { method: "PUT", token, body })).data;
    if (r) { saveFile(r.file, edit.customer); setNote("Saved. A new licence file with the new terms was downloaded: the customer must import it."); }
    setEdit(null);
  });

  if (!signing) return <p style={{ color: error ? "#b3412f" : "#6b7a70" }}>{error || "Loading..."}</p>;
  return (
    <div style={{ display: "grid", gap: 14 }}>
      {!signing.configured ? (
        <div style={{ ...card, background: "#fff8e8", display: "grid", gap: 6, fontSize: 13 }}>
          <strong>Licence signing is not set up yet</strong>
          <span>Licences are signed with a private key that only your server holds. To make one: on your own computer, in the <code>backend</code> folder, run <code>node scripts/licence-keygen.mjs</code>. Put the PRIVATE line in Render as <code>LICENSE_SIGNING_KEY</code> and redeploy. Never paste it in chat or e-mail. Keep a safe copy.</span>
        </div>
      ) : (
        <div style={{ ...card, display: "grid", gap: 6, fontSize: 13, background: "#f4f8f5" }}>
          <strong>Public key for the installer (safe to share)</strong>
          <code style={{ wordBreak: "break-all", fontSize: 12 }}>{signing.publicKey}</code>
          <div><button style={small} onClick={() => void navigator.clipboard?.writeText(signing.publicKey ?? "")}>Copy</button></div>
        </div>
      )}
      <div style={{ ...card, display: "grid", gap: 8, fontSize: 13, background: "#fffdf5" }}>
        <strong>Before you rely on this</strong>
        <span>The nexaPOS Server installer checks these files: that they are genuine, made for that computer, and not expired. The installer carries the public key shown above, so it must be the key of the private key on your server. A licence stops edited or copied files; it cannot stop someone who modifies the installed program, and a computer that never goes online cannot learn about a revocation until its offline period ends. Staff, branch and terminal limits and the module list are enforced by the shop server. A "terminal" is a browser or PC that used the server in the last 15 minutes. A licence with no modules listed does not restrict modules.</span>
      </div>

      <div style={{ ...card, display: "grid", gap: 8 }}>
        <strong style={{ fontSize: 14 }}>Issue a licence</strong>
        <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
          <label style={lab}>Customer<input style={input} value={form.customerName} onChange={(e) => setForm({ ...form, customerName: e.target.value })} /></label>
          <label style={lab}>Plan (fills in limits and features)<select style={input} value={form.planId} onChange={(e) => { const p = plans.find((x) => x.id === e.target.value); setForm({ ...form, planId: e.target.value, maxEmployees: p?.maxEmployees != null ? String(p.maxEmployees) : "", maxBranches: p?.maxBranches != null ? String(p.maxBranches) : "" }); setPickMods(p && p.modules && p.modules.length ? { restrict: true, modules: p.modules } : { restrict: false, modules: [] }); }}><option value="">No plan</option>{plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label style={lab}>Device code from their installer<input style={input} value={form.deviceId} onChange={(e) => setForm({ ...form, deviceId: e.target.value.trim() })} placeholder="XXXX-XXXX-XXXX-XXXX" /></label>
          <label style={lab}>Device name (optional)<input style={input} value={form.deviceLabel} onChange={(e) => setForm({ ...form, deviceLabel: e.target.value })} placeholder="Counter PC" /></label>
          <label style={lab}>Kind<select style={input} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}><option value="perpetual">One-time (no end date)</option><option value="term">Fixed term</option></select></label>
          {form.kind === "term" && <label style={lab}>Ends on<input style={input} type="date" value={form.termEndsAt} onChange={(e) => setForm({ ...form, termEndsAt: e.target.value })} /></label>}
          <label style={lab}>Maintenance and updates until<input style={input} type="date" value={form.maintenanceUntil} onChange={(e) => setForm({ ...form, maintenanceUntil: e.target.value })} /></label>
          <label style={lab}>Terminals allowed<input style={input} inputMode="numeric" value={form.maxTerminals} onChange={(e) => setForm({ ...form, maxTerminals: e.target.value.replace(/\D/g, "") })} placeholder="no limit" /></label>
          <label style={lab}>Staff allowed<input style={input} inputMode="numeric" value={form.maxEmployees} onChange={(e) => setForm({ ...form, maxEmployees: e.target.value.replace(/\D/g, "") })} placeholder="no limit" /></label>
          <label style={lab}>Branches allowed<input style={input} inputMode="numeric" value={form.maxBranches} onChange={(e) => setForm({ ...form, maxBranches: e.target.value.replace(/\D/g, "") })} placeholder="no limit" /></label>
          <label style={lab}>Days it works offline<input style={input} inputMode="numeric" value={form.offlineDays} onChange={(e) => setForm({ ...form, offlineDays: e.target.value.replace(/\D/g, "") })} /></label>
        </div>
        <ModulePicker restrict={pickMods.restrict} modules={pickMods.modules} onChange={(restrict, modules) => setPickMods({ restrict, modules })} />
        <div><button style={primary} disabled={busy || !signing.configured || !form.customerName.trim() || !form.deviceId || (form.kind === "term" && !form.termEndsAt) || (pickMods.restrict && pickMods.modules.length === 0)} onClick={() => void issue()}>Issue and download file</button></div>
      </div>
      {error && <p role="alert" style={{ margin: 0, color: "#b3412f" }}>{error}</p>}
      {note && <p role="status" style={{ margin: 0, color: "#176b4d" }}>{note}</p>}

      <div style={{ ...card, padding: 0, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead><tr><th style={th}>Customer</th><th style={th}>Device</th><th style={th}>Terms</th><th style={th}>Last check-in</th><th style={th}>Status</th><th style={th} /></tr></thead>
          <tbody>
            {rows.map((l) => (
              <tr key={l.id} style={{ borderTop: "1px solid #e8eee9", opacity: l.status === "revoked" ? 0.6 : 1 }}>
                <td style={td}>{l.customer}{l.plan && <div style={{ fontSize: 12, color: "#52625a" }}>{l.plan}</div>}</td>
                <td style={td}>{l.deviceLabel && <div>{l.deviceLabel}</div>}<code style={{ fontSize: 11 }}>{l.deviceId}</code></td>
                <td style={td}>{l.kind === "term" ? `Until ${day(l.termEndsAt)}` : "One-time"}<div style={{ fontSize: 12, color: "#52625a" }}>Staff {lim(l.limits.employees)} · Branches {lim(l.limits.branches)} · Terminals {lim(l.limits.terminals)}{l.maintenanceUntil ? ` · Updates until ${day(l.maintenanceUntil)}` : ""}</div><div style={{ fontSize: 12, color: "#176b4d", marginTop: 2 }}>Includes: {modulesText(l)}{l.strictModules === false && l.modules.length > 0 ? " (older licence: also keeps expenses, shifts, branches, M-PESA statement and staff)" : ""}</div></td>
                <td style={td}>{stamp(l.lastCheckInAt)}{l.checkInCount > 0 && <small style={{ color: "#6b7a70" }}> ({l.checkInCount})</small>}</td>
                <td style={td}>{l.status === "revoked" ? <span style={{ color: "#b3412f" }}>Revoked{l.revokeReason ? `: ${l.revokeReason}` : ""}</span> : "Active"}</td>
                <td style={{ ...td, whiteSpace: "nowrap" }}>{l.status === "active" && <><button style={small} disabled={busy} onClick={() => void download(l)}>Download file</button> <button style={small} onClick={() => setEdit({ id: l.id, customer: l.customer, maxTerminals: l.limits.terminals == null ? "" : String(l.limits.terminals), maintenanceUntil: l.maintenanceUntil ? l.maintenanceUntil.slice(0, 10) : "", maxEmployees: l.limits.employees == null ? "" : String(l.limits.employees), maxBranches: l.limits.branches == null ? "" : String(l.limits.branches), restrict: l.modules.length > 0, modules: l.modules, orig: JSON.stringify([...l.modules].sort()) })}>Edit terms</button> <button style={small} disabled={busy} onClick={() => rebind(l)}>Change device</button> <button style={small} onClick={() => setCloud(l)}>Cloud copy</button> <button style={small} disabled={busy} onClick={() => revoke(l)}>Revoke</button></>}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={6} style={{ ...td, color: "#6b7a70" }}>No licences issued yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {cloud && <CloudCopy key={cloud.id} token={token} licence={cloud} onClose={() => setCloud(null)} />}
      {edit && (
        <div style={{ ...card, display: "grid", gap: 8 }}>
          <strong style={{ fontSize: 14 }}>Edit terms: {edit.customer}</strong>
          <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
            <label style={lab}>Terminals allowed<input style={input} inputMode="numeric" value={edit.maxTerminals} onChange={(e) => setEdit({ ...edit, maxTerminals: e.target.value.replace(/\D/g, "") })} placeholder="no limit" /></label>
            <label style={lab}>Staff allowed<input style={input} inputMode="numeric" value={edit.maxEmployees} onChange={(e) => setEdit({ ...edit, maxEmployees: e.target.value.replace(/\D/g, "") })} placeholder="no limit" /></label>
            <label style={lab}>Branches allowed<input style={input} inputMode="numeric" value={edit.maxBranches} onChange={(e) => setEdit({ ...edit, maxBranches: e.target.value.replace(/\D/g, "") })} placeholder="no limit" /></label>
            <label style={lab}>Maintenance and updates until<input style={input} type="date" value={edit.maintenanceUntil} onChange={(e) => setEdit({ ...edit, maintenanceUntil: e.target.value })} /></label>
          </div>
          <ModulePicker restrict={edit.restrict} modules={edit.modules} onChange={(restrict, modules) => setEdit({ ...edit, restrict, modules })} />
          <div style={{ display: "flex", gap: 8 }}><button style={primary} disabled={busy || (edit.restrict && edit.modules.length === 0)} onClick={() => void saveEdit()}>Save and download new file</button><button style={small} onClick={() => setEdit(null)}>Cancel</button></div>
        </div>
      )}
    </div>
  );
}
