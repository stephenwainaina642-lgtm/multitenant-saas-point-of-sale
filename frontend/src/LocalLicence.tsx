import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { isBusinessOwner } from "./permissions";

/** Offline shop server only: the licence state, the computer's device code and where the owner installs the licence file.
 *  On the online service the endpoint does not exist, so both pieces render nothing. */
type Lic = {
  enforced: boolean; state: string; restricted: boolean; message: string; daysLeft: number | null; deviceId: string;
  customer: string | null; plan: string | null; kind: string | null; termEndsAt: string | null;
  limits: { employees: number | null; branches: number | null; terminals: number | null } | null;
};
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again.");
const btn: React.CSSProperties = { padding: "9px 14px", border: 0, borderRadius: 8, background: "#176b4d", color: "#fff", fontWeight: 700, cursor: "pointer" };
const ghost: React.CSSProperties = { padding: "7px 11px", border: "1px solid #cfd9d2", borderRadius: 8, background: "#fff", cursor: "pointer", fontSize: 13 };

function useLicence() {
  const [lic, setLic] = useState<Lic | null>(null);
  const load = useCallback(async () => {
    try { setLic((await apiRequest<Lic>("/local-licence")).data ?? null); } catch { setLic(null); }
  }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 5 * 60_000); return () => clearInterval(t); }, [load]);
  return { lic, load, setLic };
}

export function LocalLicenceBanner() {
  const { lic } = useLicence();
  if (!lic || !lic.enforced || lic.state === "valid") return null;
  const bad = lic.restricted;
  return (
    <div role={bad ? "alert" : "status"} style={{ background: bad ? "#fdecea" : "#fff6e0", color: bad ? "#8f2b1d" : "#7a5200", padding: "10px 16px", fontSize: 14, borderBottom: "1px solid #e6d3a3" }}>
      {lic.message} {isBusinessOwner() ? "Open Settings > Licence." : "Ask the owner to open Settings > Licence."}
    </div>
  );
}

export function LocalLicencePanel() {
  const owner = isBusinessOwner();
  const { lic, load, setLic } = useLicence();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  if (!owner || !lic || !lic.enforced) return null;

  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(""); setNote(""); try { await fn(); } catch (e) { setError(errText(e)); } finally { setBusy(false); } };
  const install = (f: File | undefined) => f && run(async () => {
    let file: unknown;
    try { file = JSON.parse(await f.text()); } catch { throw new Error("That is not a licence file. Choose the file nexaPOS sent you."); }
    setLic((await apiRequest<Lic>("/local-licence", { method: "POST", body: { file } })).data ?? null);
    setNote("Licence installed.");
  });
  const checkNow = () => run(async () => {
    const r = await apiRequest<Lic>("/local-licence/check-in", { method: "POST", body: {} });
    setLic(r.data ?? null); setNote("Licence checked."); await load();
  });
  const lim = (n: number | null | undefined) => (n == null ? "no limit" : String(n));

  return (
    <section aria-label="Licence" style={{ background: "#fff", border: "1px solid #dfe7e1", borderRadius: 12, padding: 16, display: "grid", gap: 10, maxWidth: 720, margin: "16px 0" }}>
      <h3 style={{ margin: 0 }}>Licence</h3>
      <p style={{ margin: 0, fontSize: 14 }}>{lic.message}</p>
      {lic.customer && (
        <p style={{ margin: 0, fontSize: 14, color: "#46554b" }}>
          {lic.customer} · {lic.plan ?? "Licence"}{lic.kind === "term" && lic.termEndsAt ? ` · until ${new Date(lic.termEndsAt).toLocaleDateString("en-KE", { dateStyle: "medium" })}` : ""}
          {lic.limits ? ` · staff ${lim(lic.limits.employees)}, branches ${lim(lic.limits.branches)}` : ""}
        </p>
      )}
      <p style={{ margin: 0, fontSize: 14 }}>
        This computer's device code: <strong style={{ fontFamily: "monospace", userSelect: "all" }}>{lic.deviceId || "not available"}</strong>
        <br /><small style={{ color: "#6b7a70" }}>Send this code to nexaPOS when you buy or move a licence. A licence only works on the computer it was made for.</small>
      </p>
      {error && <p role="alert" style={{ margin: 0, color: "#b3412f", fontSize: 14 }}>{error}</p>}
      {note && <p role="status" style={{ margin: 0, color: "#176b4d", fontSize: 14 }}>{note}</p>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <label style={{ ...btn, display: "inline-block", opacity: busy ? 0.6 : 1 }}>
          Install licence file
          <input type="file" accept=".nexalicence,.nexalic,.json,application/json" disabled={busy} style={{ display: "none" }} onChange={(e) => { void install(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
        <button style={ghost} disabled={busy} onClick={() => void checkNow()}>Check licence now (needs internet)</button>
      </div>
    </section>
  );
}

type SyncInfo = { configured: boolean; canSync: boolean; installId: string | null; lastPushAt: string | null; lastOkAt: string | null; lastError: string | null; waiting: number };

/** Offline shop server only: keeps a copy of this shop's sales, stock and reports in the nexaPOS cloud, so the owner can see them on a phone. */
export function LocalSyncPanel() {
  const owner = isBusinessOwner();
  const [info, setInfo] = useState<SyncInfo | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setInfo((await apiRequest<SyncInfo>("/local-sync")).data ?? null); } catch { setInfo(null); }
  }, []);
  useEffect(() => { if (owner) { void load(); const t = setInterval(() => void load(), 60_000); return () => clearInterval(t); } }, [owner, load]);
  if (!owner || !info) return null;

  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(""); setNote(""); try { await fn(); } catch (e) { setError(errText(e)); } finally { setBusy(false); } };
  const save = () => run(async () => {
    setInfo((await apiRequest<SyncInfo>("/local-sync/token", { method: "PUT", body: { token } })).data ?? null);
    setToken(""); setNote("Saved. This shop will start sending its records to the cloud.");
  });
  const remove = () => run(async () => {
    if (!window.confirm("Stop sending this shop's records to the cloud? Nothing already in the cloud is deleted.")) return;
    setInfo((await apiRequest<SyncInfo>("/local-sync/token", { method: "DELETE" })).data ?? null);
  });
  const syncNow = () => run(async () => {
    const r = await apiRequest<SyncInfo>("/local-sync/run", { method: "POST", body: {} });
    setInfo(r.data ?? null); setNote(r.message ?? "Done.");
  });
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" }) : "never");

  return (
    <section aria-label="Cloud backup" style={{ background: "#fff", border: "1px solid #dfe7e1", borderRadius: 12, padding: 16, display: "grid", gap: 10, maxWidth: 720, margin: "16px 0" }}>
      <h3 style={{ margin: 0 }}>Cloud copy</h3>
      {!info.configured ? (
        <>
          <p style={{ margin: 0, fontSize: 14 }}>Keep a copy of your sales, stock and reports in the nexaPOS cloud, so you can check the shop from your phone and have a backup away from this computer. Your shop keeps working without internet; the copy catches up when it is back.</p>
          <p style={{ margin: 0, fontSize: 13, color: "#6b7a70" }}>Ask nexaPOS to switch this on for your shop. They will give you a token to paste here. Staff passwords and sign-in details are never sent.</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input aria-label="Sync token" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Paste the token (starts with nxs_)" autoComplete="off" style={{ flex: "1 1 260px", padding: 9, border: "1px solid #cfd9d2", borderRadius: 8 }} />
            <button style={btn} disabled={busy || token.trim().length < 20} onClick={() => void save()}>Save token</button>
          </div>
        </>
      ) : (
        <>
          <p style={{ margin: 0, fontSize: 14 }}>
            {info.lastError
              ? <span style={{ color: "#b3412f" }}>Not up to date: {info.lastError}</span>
              : info.waiting === 0 && info.lastOkAt ? <>Up to date. Last copied {when(info.lastOkAt)}.</>
              : info.waiting === 0 ? <>Nothing to copy yet.</>
              : <>Copying. {info.waiting} record{info.waiting === 1 ? "" : "s"} waiting; last copied {when(info.lastOkAt)}.</>}
          </p>
          {info.lastError && info.waiting > 0 && <p style={{ margin: 0, fontSize: 13, color: "#6b7a70" }}>{info.waiting} record{info.waiting === 1 ? "" : "s"} waiting. Selling is not affected.</p>}
          {!info.canSync && <p style={{ margin: 0, fontSize: 13, color: "#b3412f" }}>This install has no cloud address. Reinstall with the latest nexaPOS Server.</p>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button style={btn} disabled={busy || !info.canSync} onClick={() => void syncNow()}>Copy now</button>
            <button style={ghost} disabled={busy} onClick={() => void remove()}>Stop cloud copy</button>
          </div>
        </>
      )}
      {error && <p role="alert" style={{ margin: 0, color: "#b3412f", fontSize: 14 }}>{error}</p>}
      {note && <p role="status" style={{ margin: 0, color: "#176b4d", fontSize: 14 }}>{note}</p>}
    </section>
  );
}
