import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { isLocalServer } from "../lib/local-recovery.js";
import { decryptCredential, encryptCredential, encryptionReady } from "../modules/integrations/encryption.js";
import { callKra, EtimsError, OSCU_BASE, type Call, type Conn } from "./client.js";

type Row = {
  enabled: boolean; mode: "oscu" | "vscu"; environment: "sandbox" | "live"; vscu_url: string | null; tin: string | null; bhf_id: string;
  device_serial: string | null; tax_map: Record<string, string>; cmc_key_enc: string | null; cmc_key_version: number | null; sdc_id: string | null;
  default_item_class: string | null; mrc_no: string | null; taxpayer_name: string | null; activated_at: Date | null; last_error: string | null; last_checked_at: Date | null;
};

const ctx = (businessId: bigint) => ({ businessId, provider: "etims", name: "cmcKey" });
const TAX_LABELS = ["A", "B", "C", "D", "E"];
/** Only a shop's own server may point at a VSCU address, so the cloud site can never be made to call internal addresses. */
export const vscuAllowed = () => isLocalServer() || process.env.ETIMS_ALLOW_VSCU_URL === "true";

async function load(businessId: bigint): Promise<Row | null> {
  const [r] = await prisma.$queryRaw<Row[]>`select * from etims_settings where business_id = ${businessId}`;
  return r ?? null;
}

export function view(r: Row | null) {
  return {
    enabled: r?.enabled ?? false, mode: r?.mode ?? "oscu", environment: r?.environment ?? "sandbox", vscuUrl: r?.vscu_url ?? "http://localhost:8088",
    tin: r?.tin ?? "", bhfId: r?.bhf_id ?? "00", deviceSerial: r?.device_serial ?? "",
    taxMap: r?.tax_map ?? { standard: "B", zero_rated: "C", exempt: "A" },
    defaultItemClass: r?.default_item_class ?? "",
    activated: Boolean(r?.activated_at), activatedAt: r?.activated_at ?? null, taxpayerName: r?.taxpayer_name ?? null, sdcId: r?.sdc_id ?? null,
    lastError: r?.last_error ?? null, lastCheckedAt: r?.last_checked_at ?? null,
    vscuAllowed: vscuAllowed(), keyStorageReady: encryptionReady(),
  };
}

export async function getSettings(businessId: bigint) { return view(await load(businessId)); }

export async function saveSettings(businessId: bigint, b: Record<string, unknown>) {
  const cur = await load(businessId);
  const mode = b.mode === "vscu" ? "vscu" : b.mode === "oscu" ? "oscu" : (cur?.mode ?? "oscu");
  const environment = b.environment === "live" ? "live" : b.environment === "sandbox" ? "sandbox" : (cur?.environment ?? "sandbox");
  if (mode === "vscu" && !vscuAllowed()) throw new AppError(400, "VSCU runs on the shop's own server. On the cloud site, use OSCU.");
  const tin = String(b.tin ?? cur?.tin ?? "").trim().toUpperCase();
  if (tin && !/^[AP][0-9]{9}[A-Z]$/.test(tin)) throw new AppError(400, "KRA PIN must be a letter, 9 digits and a letter, like P051234567Q");
  const bhfId = String(b.bhfId ?? cur?.bhf_id ?? "00").trim();
  if (!/^[0-9]{2}$/.test(bhfId)) throw new AppError(400, "Branch ID must be 2 digits, like 00");
  const serial = String(b.deviceSerial ?? cur?.device_serial ?? "").trim();
  if (serial && (serial.length < 3 || serial.length > 100)) throw new AppError(400, "Device serial number must be 3 to 100 characters");
  let vscuUrl = String(b.vscuUrl ?? cur?.vscu_url ?? "http://localhost:8088").trim();
  if (mode === "vscu") {
    let u: URL;
    try { u = new URL(vscuUrl); } catch { throw new AppError(400, "VSCU address must look like http://localhost:8088"); }
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new AppError(400, "VSCU address must start with http:// or https://");
    if (/^169\.254\./.test(u.hostname)) throw new AppError(400, "That VSCU address is not allowed");
    vscuUrl = u.origin;
  }
  const taxMap = { ...(cur?.tax_map ?? { standard: "B", zero_rated: "C", exempt: "A" }), ...(typeof b.taxMap === "object" && b.taxMap ? (b.taxMap as Record<string, string>) : {}) };
  for (const [k, v] of Object.entries(taxMap)) {
    if (!/^[a-z0-9_]{1,20}$/i.test(k) || !TAX_LABELS.includes(v)) throw new AppError(400, "Each tax class must map to a KRA label from A to E");
  }
  // Changing who or what we connect to throws away the old activation: the key belongs to that exact device.
  const identityChanged = !cur || cur.mode !== mode || cur.environment !== environment || (cur.tin ?? "") !== tin || cur.bhf_id !== bhfId || (cur.device_serial ?? "") !== serial || (mode === "vscu" && (cur.vscu_url ?? "") !== vscuUrl);
  const cls = String(b.defaultItemClass ?? cur?.default_item_class ?? "").trim();
  if (cls && !/^[0-9]{10}$/.test(cls)) throw new AppError(400, "KRA item class codes are 10 digits, like 5059690800");
  const wantEnabled = b.enabled === true;
  if (wantEnabled && (identityChanged || !cur?.activated_at)) throw new AppError(400, "Activate the device with KRA before turning eTIMS on");
  await prisma.$executeRaw`
    insert into etims_settings (business_id, enabled, mode, environment, vscu_url, tin, bhf_id, device_serial, tax_map, default_item_class)
    values (${businessId}, false, ${mode}, ${environment}, ${mode === "vscu" ? vscuUrl : null}, ${tin || null}, ${bhfId}, ${serial || null}, ${JSON.stringify(taxMap)}::jsonb, ${cls || null})
    on conflict (business_id) do update set
      mode = excluded.mode, environment = excluded.environment, vscu_url = excluded.vscu_url, tin = excluded.tin, bhf_id = excluded.bhf_id,
      device_serial = excluded.device_serial, tax_map = excluded.tax_map, default_item_class = excluded.default_item_class, updated_at = now(),
      enabled = ${wantEnabled} and not ${identityChanged},
      cmc_key_enc = case when ${identityChanged} then null else etims_settings.cmc_key_enc end,
      cmc_key_version = case when ${identityChanged} then null else etims_settings.cmc_key_version end,
      sdc_id = case when ${identityChanged} then null else etims_settings.sdc_id end,
      mrc_no = case when ${identityChanged} then null else etims_settings.mrc_no end,
      taxpayer_name = case when ${identityChanged} then null else etims_settings.taxpayer_name end,
      activated_at = case when ${identityChanged} then null else etims_settings.activated_at end`;
  return getSettings(businessId);
}

/** The connection details for calls to KRA. Fails clearly when the device is not activated yet. */
export async function connectionFor(businessId: bigint, opts: { needActivated: boolean } = { needActivated: true }): Promise<Conn> {
  const r = await load(businessId);
  if (!r?.tin || !r.device_serial) throw new AppError(400, "Enter your KRA PIN, branch ID and device serial number first");
  if (opts.needActivated && !r.activated_at) throw new AppError(400, "This device is not activated with KRA yet");
  let cmcKey: string | null = null;
  if (r.mode === "oscu" && r.cmc_key_enc) cmcKey = decryptCredential(r.cmc_key_enc, r.cmc_key_version ?? 1, ctx(businessId));
  return { mode: r.mode, baseUrl: r.mode === "vscu" ? (r.vscu_url ?? "http://localhost:8088") : OSCU_BASE[r.environment], tin: r.tin, bhfId: r.bhf_id, cmcKey };
}

/** First connection: asks KRA to verify the device and (OSCU) hands back the communication key, which is stored encrypted. */
export async function activate(businessId: bigint) {
  const conn = await connectionFor(businessId, { needActivated: false });
  const r = await load(businessId);
  if (conn.mode === "oscu" && !encryptionReady()) throw new AppError(503, "Secret storage is not set up on the server yet (INTEGRATIONS_ENCRYPTION_KEY). Ask the platform administrator.");
  try {
    const reply = await callKra({ ...conn, cmcKey: null }, "init", { dvcSrlNo: r!.device_serial });
    const info = (reply.data as { info?: Record<string, string | null> } | null)?.info;
    if (!info) throw new EtimsError("001", "KRA did not return device details. Check the PIN, branch ID and serial number.");
    let enc: { ciphertext: string; keyVersion: number } | null = null;
    if (conn.mode === "oscu") {
      if (!info.cmcKey) throw new EtimsError("999", "KRA did not return a communication key.");
      enc = encryptCredential(info.cmcKey, ctx(businessId));
    }
    await prisma.$executeRaw`
      update etims_settings set activated_at = now(), last_error = null, last_checked_at = now(), updated_at = now(),
        cmc_key_enc = ${enc?.ciphertext ?? null}, cmc_key_version = ${enc?.keyVersion ?? null},
        sdc_id = ${(info.sdcId ?? info.sdicId ?? null)?.toString().slice(0, 30) ?? null}, mrc_no = ${info.mrcNo?.toString().slice(0, 30) ?? null},
        taxpayer_name = ${info.taxprNm?.toString().slice(0, 100) ?? null}
      where business_id = ${businessId}`;
    return getSettings(businessId);
  } catch (e) {
    await prisma.$executeRaw`update etims_settings set last_error = ${(e instanceof Error ? e.message : "Failed").slice(0, 300)}, last_checked_at = now() where business_id = ${businessId}`;
    throw e;
  }
}

export async function setEnabled(businessId: bigint, enabled: boolean) {
  const r = await load(businessId);
  if (enabled && !r?.activated_at) throw new AppError(400, "Activate the device with KRA before turning eTIMS on");
  await prisma.$executeRaw`update etims_settings set enabled = ${enabled}, updated_at = now() where business_id = ${businessId}`;
  return getSettings(businessId);
}

/** Cheap connection test with the stored details (does not change activation). */
export async function checkConnection(businessId: bigint) {
  const conn = await connectionFor(businessId);
  const r = await load(businessId);
  try {
    await callKra(conn, "init", { dvcSrlNo: r!.device_serial });
    await prisma.$executeRaw`update etims_settings set last_error = null, last_checked_at = now() where business_id = ${businessId}`;
  } catch (e) {
    await prisma.$executeRaw`update etims_settings set last_error = ${(e instanceof Error ? e.message : "Failed").slice(0, 300)}, last_checked_at = now() where business_id = ${businessId}`;
    throw e;
  }
  return getSettings(businessId);
}

export type { Call };
