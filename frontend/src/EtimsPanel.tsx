import { useEffect, useState } from "react";
import { apiRequest } from "./api/client";

type Etims = {
  enabled: boolean; mode: "oscu" | "vscu"; environment: "sandbox" | "live"; vscuUrl: string; tin: string; bhfId: string; deviceSerial: string;
  defaultItemClass: string; activated: boolean; taxpayerName: string | null; sdcId: string | null; lastError: string | null; vscuAllowed: boolean; keyStorageReady: boolean;
};

/** KRA eTIMS connection: PIN, branch and device serial from the KRA sign-up, then "Activate" asks KRA to confirm the device. */
export default function EtimsPanel({ canEdit }: { canEdit: boolean }) {
  const token = sessionStorage.getItem("pos_token") || "";
  const businessId = sessionStorage.getItem("pos_business_id") || "";
  const [s, setS] = useState<Etims | null>(null);
  const [f, setF] = useState({ mode: "oscu", environment: "sandbox", vscuUrl: "http://localhost:8088", tin: "", bhfId: "00", deviceSerial: "", defaultItemClass: "" });
  const [products, setProducts] = useState<{ id: string; name: string; itemClassCode: string | null; itemCode: string | null; registered: boolean }[]>([]);
  const [classes, setClasses] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const load = (d: Etims) => { setS(d); setF({ mode: d.mode, environment: d.environment, vscuUrl: d.vscuUrl, tin: d.tin, bhfId: d.bhfId, deviceSerial: d.deviceSerial, defaultItemClass: d.defaultItemClass }); };
  useEffect(() => { apiRequest<Etims>("/etims", { token, businessId }).then((r) => { if (r.data) load(r.data); }).catch(() => setS(null)); }, [token, businessId]);

  async function run(path: string, method: "PUT" | "POST", body: Record<string, unknown>, done: string) {
    setBusy(true); setMsg(""); setErr("");
    try {
      const r = await apiRequest<Etims>(path, { method, token, businessId, body });
      if (r.data) load(r.data);
      setMsg(done);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Something went wrong.");
      apiRequest<Etims>("/etims", { token, businessId }).then((r) => { if (r.data) setS(r.data); }).catch(() => undefined);
    } finally { setBusy(false); }
  }

  const loadProducts = () => apiRequest<typeof products>("/etims/products", { token, businessId }).then((r) => { if (r.data) setProducts(r.data); }).catch(() => undefined);
  useEffect(() => { if (s?.activated) void loadProducts(); }, [s?.activated]); // eslint-disable-line react-hooks/exhaustive-deps

  async function registerAll() {
    setBusy(true); setMsg(""); setErr("");
    try {
      const r = await apiRequest<{ registered: number; failed: number; firstError: string | null; stockSent: number }>("/etims/products/register-all", { method: "POST", token, businessId, body: {} });
      const d = r.data;
      if (d) { setMsg(`${d.registered} product(s) sent to KRA, stock sent for ${d.stockSent}.`); if (d.failed) setErr(`${d.failed} failed. ${d.firstError ?? ""}`); }
      void loadProducts();
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not register products."); } finally { setBusy(false); }
  }
  async function saveClass(id: string) {
    setErr("");
    try { await apiRequest(`/etims/products/${id}`, { method: "PUT", token, businessId, body: { itemClassCode: classes[id] } }); setMsg("Item class saved."); void loadProducts(); }
    catch (e) { setErr(e instanceof Error ? e.message : "Could not save the item class."); }
  }

  if (!s) return null;
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  return (
    <section className="settings-section">
      <div className="settings-section-heading">
        <div>
          <h3>KRA eTIMS</h3>
          <p>Connect this business to KRA so receipts can be signed. Use the PIN, branch ID and device serial number from your KRA eTIMS sign-up. Start with Sandbox to practise.</p>
        </div>
      </div>
      <div style={{ display: "grid", gap: 10, maxWidth: 420 }}>
        <label className="inventory-field">Connection type
          <select value={f.mode} disabled={!canEdit} onChange={(e) => set("mode", e.target.value)}>
            <option value="oscu">OSCU (online, KRA hosts it)</option>
            {s.vscuAllowed && <option value="vscu">VSCU (program on the shop computer)</option>}
          </select>
        </label>
        <label className="inventory-field">Environment
          <select value={f.environment} disabled={!canEdit} onChange={(e) => set("environment", e.target.value)}>
            <option value="sandbox">Sandbox (practice)</option>
            <option value="live">Live</option>
          </select>
        </label>
        {f.mode === "vscu" && <label className="inventory-field">VSCU address<input value={f.vscuUrl} disabled={!canEdit} onChange={(e) => set("vscuUrl", e.target.value)} /></label>}
        <label className="inventory-field">KRA PIN<input value={f.tin} placeholder="P051234567Q" maxLength={11} disabled={!canEdit} onChange={(e) => set("tin", e.target.value.toUpperCase())} /></label>
        <label className="inventory-field">Branch ID<input value={f.bhfId} maxLength={2} disabled={!canEdit} onChange={(e) => set("bhfId", e.target.value)} /></label>
        <label className="inventory-field">Device serial number<input value={f.deviceSerial} disabled={!canEdit} onChange={(e) => set("deviceSerial", e.target.value)} /></label>
        <label className="inventory-field">Default KRA item class (10 digits)<input value={f.defaultItemClass} maxLength={10} placeholder="5059690800" disabled={!canEdit} onChange={(e) => set("defaultItemClass", e.target.value.replace(/\D/g, ""))} /></label>
        <small>
          Status: {s.enabled ? "On" : s.activated ? "Activated, switched off" : "Not activated"}
          {s.taxpayerName ? ` · ${s.taxpayerName}` : ""}
        </small>
        {!s.keyStorageReady && f.mode === "oscu" && <small role="alert" style={{ color: "#b42318" }}>Secret storage is not set up on the server yet, so OSCU cannot be activated.</small>}
        {canEdit ? (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="settings-save-button" disabled={busy} onClick={() => run("/etims", "PUT", f, "Details saved. Activate next.")}>Save details</button>
            <button type="button" className="pos-secondary-button" disabled={busy || !s.tin} onClick={() => run("/etims/activate", "POST", {}, "Device activated with KRA.")}>Activate with KRA</button>
            {s.activated && <button type="button" className="pos-secondary-button" disabled={busy} onClick={() => run("/etims/enable", "POST", { enabled: !s.enabled }, s.enabled ? "eTIMS is off." : "eTIMS is on.")}>{s.enabled ? "Turn off" : "Turn on"}</button>}
          </div>
        ) : <small>Only the business owner can change this.</small>}
        {canEdit && s.activated && <button type="button" className="pos-secondary-button" disabled={busy} onClick={registerAll}>Send products and stock to KRA</button>}
        {msg && <small role="status">{msg}</small>}
        {(err || s.lastError) && <small role="alert" style={{ color: "#b42318" }}>{err || s.lastError}</small>}
      </div>
      {canEdit && s.activated && products.length > 0 && (
        <details style={{ marginTop: 12, maxWidth: 560 }}>
          <summary>Product KRA classes ({products.filter((p) => p.registered).length} of {products.length} sent to KRA)</summary>
          <div style={{ display: "grid", gap: 6, marginTop: 8 }}>
            {products.map((p) => (
              <div key={p.id} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ flex: "1 1 160px" }}>{p.name}{p.registered ? "" : " (not sent yet)"}</span>
                <input style={{ width: 130 }} inputMode="numeric" maxLength={10} placeholder={f.defaultItemClass || "default"} value={classes[p.id] ?? p.itemClassCode ?? ""} onChange={(e) => setClasses((c) => ({ ...c, [p.id]: e.target.value.replace(/\D/g, "") }))} />
                <button type="button" className="pos-secondary-button" disabled={(classes[p.id] ?? "").length !== 10} onClick={() => saveClass(p.id)}>Save</button>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
