import { useEffect, useState } from "react";
import { apiRequest } from "./api/client";

type Settings = { enabled: boolean; spendPerPoint: number; pointValue: number };

/** Owner switch for customer loyalty points: how much a customer spends to earn a point, and what a point is worth at the till. */
export default function LoyaltyPanel({ canEdit }: { canEdit: boolean }) {
  const token = sessionStorage.getItem("pos_token") || "";
  const businessId = sessionStorage.getItem("pos_business_id") || "";
  const [s, setS] = useState<Settings | null>(null);
  const [spend, setSpend] = useState("100");
  const [value, setValue] = useState("1");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    apiRequest<Settings>("/loyalty", { token, businessId })
      .then((r) => { if (r.data) { setS(r.data); setSpend(String(r.data.spendPerPoint)); setValue(String(r.data.pointValue)); } })
      .catch(() => setS(null));
  }, [token, businessId]);

  async function save(enabled: boolean) {
    setBusy(true); setMsg(""); setErr("");
    try {
      const r = await apiRequest<Settings>("/loyalty", { method: "PUT", token, businessId, body: { enabled, spendPerPoint: Number(spend), pointValue: Number(value) } });
      if (r.data) setS(r.data);
      setMsg(enabled ? "Loyalty points are on." : "Loyalty points are off.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save loyalty settings.");
    } finally { setBusy(false); }
  }

  if (!s) return null;
  return (
    <section className="settings-section">
      <div className="settings-section-heading">
        <div>
          <h3>Loyalty points</h3>
          <p>Named customers earn points on what they pay. They can spend points as a discount on a later sale. Voiding a sale takes back what it gave.</p>
        </div>
      </div>
      <div style={{ display: "grid", gap: 10, maxWidth: 360 }}>
        <label className="inventory-field">
          Customer earns 1 point for every (KSh)
          <input type="number" min="1" step="1" value={spend} disabled={!canEdit} onChange={(e) => setSpend(e.target.value)} />
        </label>
        <label className="inventory-field">
          Each point is worth (KSh) off
          <input type="number" min="0.01" step="0.01" value={value} disabled={!canEdit} onChange={(e) => setValue(e.target.value)} />
        </label>
        {canEdit ? (
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="settings-save-button" disabled={busy} onClick={() => save(true)}>{s.enabled ? "Save" : "Turn on"}</button>
            {s.enabled && <button type="button" className="pos-secondary-button" disabled={busy} onClick={() => save(false)}>Turn off</button>}
          </div>
        ) : (
          <small>Only the business owner can change this. Currently {s.enabled ? "on" : "off"}.</small>
        )}
        {msg && <small role="status">{msg}</small>}
        {err && <small role="alert" style={{ color: "#b42318" }}>{err}</small>}
      </div>
    </section>
  );
}
