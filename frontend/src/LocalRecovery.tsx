import { useEffect, useState } from "react";
import { apiRequest } from "./api/client";
import { isBusinessOwner } from "./permissions";
import PasswordInput from "./PasswordInput";

/** Offline shop server only. There is no e-mail on that install, so the owner keeps a recovery code instead.
 *  On the online service the endpoint does not exist and none of this shows. */
const Brand = () => (
  <div className="auth-brand"><span className="auth-brand-mark">P</span><span>POS<span className="auth-brand-light"> Suite</span></span></div>
);
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again.");

export async function recoveryConfigured(): Promise<boolean> {
  try { return Boolean((await apiRequest<{ configured: boolean }>("/local-recovery")).data?.configured); } catch { return false; }
}

/** Shows a recovery code once. The person cannot continue until they say they have saved it. */
export function RecoveryCodeScreen({ code, onDone, title = "Save your recovery code" }: { code: string; onDone: () => void; title?: string }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <main className="auth-page">
      <section className="auth-card">
        <Brand />
        <h1>{title}</h1>
        <p className="auth-subtitle">This shop server has no e-mail, so this code is the only way back in if you forget the owner's password. It is shown <strong>once</strong>. Write it on paper and keep it somewhere safe, away from the till. Anyone who has it can set a new owner password.</p>
        <p style={{ fontFamily: "monospace", fontSize: 28, fontWeight: 700, letterSpacing: 2, textAlign: "center", margin: "18px 0", userSelect: "all" }}>{code}</p>
        <div style={{ display: "flex", gap: 8, justifyContent: "center", marginBottom: 14 }}>
          <button type="button" className="auth-submit" style={{ width: "auto", padding: "8px 16px" }} onClick={() => { void navigator.clipboard?.writeText(code).then(() => setCopied(true)).catch(() => undefined); }}>{copied ? "Copied" : "Copy"}</button>
          <button type="button" className="auth-submit" style={{ width: "auto", padding: "8px 16px" }} onClick={() => window.print()}>Print</button>
        </div>
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 14, marginBottom: 14 }}>
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} style={{ marginTop: 3 }} />
          <span>I have written the code down and stored it safely.</span>
        </label>
        <button className="auth-submit" type="button" disabled={!saved} onClick={onDone}>Continue</button>
      </section>
    </main>
  );
}

/** Sign-in help: set a new owner password with the recovery code. */
export function RecoveryResetScreen({ onBack }: { onBack: () => void }) {
  const [code, setCode] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [fresh, setFresh] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMessage("");
    try {
      const r = await apiRequest<{ newRecoveryCode: string }>("/local-recovery/reset", { method: "POST", body: { code, newPassword: pw } });
      setFresh(r.data?.newRecoveryCode ?? "");
      if (!r.data?.newRecoveryCode) onBack();
    } catch (err) { setMessage(errText(err)); } finally { setBusy(false); }
  }

  if (fresh) return <RecoveryCodeScreen code={fresh} title="Password changed. Here is your new recovery code" onDone={onBack} />;
  return (
    <main className="auth-page">
      <section className="auth-card">
        <Brand />
        <p className="auth-eyebrow">ACCOUNT HELP</p>
        <h1>Reset the owner password</h1>
        <p className="auth-subtitle">Type the recovery code you saved when you created this business, then choose a new password. The code you use now stops working and you get a new one.</p>
        <form onSubmit={submit}>
          <label className="auth-label" htmlFor="rc-code">Recovery code</label>
          <input id="rc-code" className="auth-input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX" autoComplete="off" autoCapitalize="characters" spellCheck={false} required />
          <label className="auth-label" htmlFor="rc-pw">New password</label>
          <PasswordInput id="rc-pw" className="auth-input" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="At least 8 characters" autoComplete="new-password" minLength={8} required />
          {message && <p className="auth-message" role="alert">{message}</p>}
          <button className="auth-submit" type="submit" disabled={busy}>{busy ? "Please wait..." : "Set new password"}</button>
        </form>
        <p className="auth-switch"><button type="button" onClick={onBack}>Back to sign in</button></p>
      </section>
    </main>
  );
}

/** Settings box for the owner: make a new recovery code (the old one stops working). */
export function LocalRecoveryPanel() {
  const [shown, setShown] = useState<boolean | null>(null);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  useEffect(() => { void apiRequest("/local-recovery").then(() => setShown(true)).catch(() => setShown(false)); }, []);
  if (!shown || !isBusinessOwner()) return null;
  if (code) return <RecoveryCodeScreen code={code} title="Your new recovery code" onDone={() => { setCode(""); setPw(""); }} />;

  async function make(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try { setCode((await apiRequest<{ recoveryCode: string }>("/local-recovery/new-code", { method: "POST", body: { password: pw } })).data?.recoveryCode ?? ""); }
    catch (err) { setError(errText(err)); } finally { setBusy(false); }
  }
  return (
    <section aria-label="Recovery code" style={{ background: "#fff", border: "1px solid #dfe7e1", borderRadius: 12, padding: 16, display: "grid", gap: 10, maxWidth: 720, margin: "16px 0" }}>
      <h3 style={{ margin: 0 }}>Recovery code</h3>
      <p style={{ margin: 0, fontSize: 14 }}>If you forget the owner password, the recovery code on the sign-in page ("Forgot password?") lets you set a new one. Lost the code? Make a new one here. The old code stops working.</p>
      <form onSubmit={make} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ minWidth: 240 }}><PasswordInput id="rc-own-pw" className="auth-input" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Your current password" autoComplete="current-password" required /></div>
        <button type="submit" disabled={busy || !pw} style={{ padding: "9px 14px", border: 0, borderRadius: 8, background: "#176b4d", color: "#fff", fontWeight: 700, cursor: "pointer" }}>{busy ? "Please wait..." : "Make a new recovery code"}</button>
      </form>
      {error && <p role="alert" style={{ margin: 0, color: "#b3412f", fontSize: 14 }}>{error}</p>}
    </section>
  );
}
