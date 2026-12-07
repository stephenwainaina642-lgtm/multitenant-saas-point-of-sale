import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import QRCode from "qrcode";
import { apiRequest } from "./api/client";
import PasswordInput from "./PasswordInput";

/** Optional second step at sign-in: a code from an authenticator app. Recommended for owners. */
export default function TwoFactorPanel() {
  const token = () => sessionStorage.getItem("pos_token") || "";
  const [status, setStatus] = useState<{ enabled: boolean; recoveryLeft: number } | null>(null);
  const [mode, setMode] = useState<"idle" | "password" | "scan" | "codes" | "off">("idle");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [qr, setQr] = useState("");
  const [recovery, setRecovery] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = () => apiRequest<{ enabled: boolean; recoveryLeft: number }>("/auth/2fa", { token: token() }).then((r) => setStatus(r.data ?? null)).catch(() => setStatus(null));
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (setup) QRCode.toDataURL(setup.uri, { margin: 1, width: 220 }).then(setQr).catch(() => setQr("")); }, [setup]);

  const reset = () => { setMode("idle"); setPassword(""); setCode(""); setSetup(null); setQr(""); setError(""); };
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(""); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : "Something went wrong."); } finally { setBusy(false); } };

  const begin = (ev: FormEvent) => { ev.preventDefault(); void run(async () => {
    const r = await apiRequest<{ secret: string; uri: string }>("/auth/2fa/setup", { method: "POST", token: token(), body: { password } });
    setSetup(r.data!); setPassword(""); setMode("scan");
  }); };
  const enable = (ev: FormEvent) => { ev.preventDefault(); void run(async () => {
    const r = await apiRequest<{ recoveryCodes: string[] }>("/auth/2fa/enable", { method: "POST", token: token(), body: { code } });
    setRecovery(r.data!.recoveryCodes); setCode(""); setSetup(null); setMode("codes"); await load();
  }); };
  const disable = (ev: FormEvent) => { ev.preventDefault(); void run(async () => {
    await apiRequest("/auth/2fa/disable", { method: "POST", token: token(), body: { password, code } });
    reset(); await load();
  }); };

  const box: React.CSSProperties = { display: "grid", gap: 6, maxWidth: 360 };
  if (!status) return null;
  return (
    <article className="panel" style={{ padding: 24, marginTop: 20 }}>
      <div className="panel-heading"><div>
        <h2>Two-step sign-in {status.enabled && <span style={{ color: "#067647", fontSize: 14 }}>· On</span>}</h2>
        <p>Adds a code from an authenticator app (Google Authenticator, Microsoft Authenticator, Authy) when you sign in, so a stolen password alone is not enough. Recommended for owners.</p>
      </div></div>

      {mode === "idle" && (status.enabled
        ? <div style={{ display: "grid", gap: 10 }}>
            <p style={{ margin: 0 }}>You have {status.recoveryLeft} recovery code{status.recoveryLeft === 1 ? "" : "s"} left. {status.recoveryLeft <= 3 && <strong>Running low: turn this off and on again to get new ones.</strong>}</p>
            <div><button type="button" className="button-secondary" onClick={() => setMode("off")}>Turn off</button></div>
          </div>
        : <div><button type="button" className="button-primary" onClick={() => setMode("password")}>Turn on</button></div>)}

      {mode === "password" && (
        <form onSubmit={begin} style={{ display: "grid", gap: 14 }}>
          <label style={box}>Your password, to continue
            <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {error && <p role="alert" style={{ color: "#b42318", margin: 0 }}>{error}</p>}
          <div style={{ display: "flex", gap: 8 }}><button className="button-primary" disabled={busy}>{busy ? "Please wait..." : "Continue"}</button><button type="button" className="button-secondary" onClick={reset}>Cancel</button></div>
        </form>)}

      {mode === "scan" && setup && (
        <form onSubmit={enable} style={{ display: "grid", gap: 14 }}>
          <p style={{ margin: 0 }}>1. In your authenticator app, add an account by scanning this picture{" "}
            (on a phone, <a href={setup.uri}>tap here to open the app</a> instead).</p>
          {qr && <img src={qr} alt="Scan this with your authenticator app" width={220} height={220} />}
          <p style={{ margin: 0, fontSize: 13 }}>Cannot scan? Type this key into the app: <code style={{ wordBreak: "break-all" }}>{setup.secret}</code></p>
          <label style={box}>2. Type the 6-digit code the app shows
            <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required />
          </label>
          {error && <p role="alert" style={{ color: "#b42318", margin: 0 }}>{error}</p>}
          <div style={{ display: "flex", gap: 8 }}><button className="button-primary" disabled={busy || code.length !== 6}>{busy ? "Checking..." : "Turn on"}</button><button type="button" className="button-secondary" onClick={reset}>Cancel</button></div>
        </form>)}

      {mode === "codes" && (
        <div style={{ display: "grid", gap: 12 }}>
          <p role="status" style={{ margin: 0, color: "#067647" }}>Two-step sign-in is on.</p>
          <p style={{ margin: 0 }}><strong>Save these recovery codes now.</strong> Each works once if you lose your phone. They will not be shown again.</p>
          <pre style={{ margin: 0, padding: 12, background: "#f4f8f5", borderRadius: 10, columns: 2, fontSize: 15 }}>{recovery.join("\n")}</pre>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="button-secondary" onClick={() => void navigator.clipboard?.writeText(recovery.join("\n"))}>Copy</button>
            <button type="button" className="button-primary" onClick={reset}>I have saved them</button>
          </div>
        </div>)}

      {mode === "off" && (
        <form onSubmit={disable} style={{ display: "grid", gap: 14 }}>
          <label style={box}>Your password
            <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          <label style={box}>Code from your app (or a recovery code)
            <input autoComplete="one-time-code" maxLength={12} value={code} onChange={(e) => setCode(e.target.value)} required />
          </label>
          {error && <p role="alert" style={{ color: "#b42318", margin: 0 }}>{error}</p>}
          <div style={{ display: "flex", gap: 8 }}><button className="button-primary" disabled={busy}>{busy ? "Please wait..." : "Turn off"}</button><button type="button" className="button-secondary" onClick={reset}>Cancel</button></div>
        </form>)}
    </article>
  );
}
