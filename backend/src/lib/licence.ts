import crypto from "node:crypto";

/**
 * Licence files for local (offline) installs.
 *
 * A licence file is { payload, signature }: `payload` is the licence details as base64url JSON, and `signature` is an
 * Ed25519 signature over that exact payload text. Only the nexaPOS server holds the private key, so a file cannot be
 * edited or invented without it. The installer carries the PUBLIC key and calls verifyFile / licenceState offline.
 *
 * What this protects, honestly: it stops edited, copied-to-another-device and forged licence files. It cannot stop a
 * determined person who has the installed program and patches it, and a device that never goes online cannot learn
 * that its licence was revoked until its offline window (validUntil + graceDays) runs out.
 */

export type LicencePayload = {
  v: 1;
  licenceId: string;
  customer: string;
  plan: string | null;
  kind: "perpetual" | "term";
  deviceId: string;
  modules: string[];
  /** true = exactly these modules; absent/false = an older licence that also keeps the features that used to be core. */
  strictModules?: boolean;
  limits: { employees: number | null; branches: number | null; terminals: number | null };
  issuedAt: string;
  termEndsAt: string | null;
  maintenanceUntil: string | null;
  /** The newest date this file works without a check-in with the server. */
  validUntil: string;
  graceDays: number;
};
export type LicenceFile = { payload: string; signature: string };
export type LicenceState = {
  state: "valid" | "check_in_due" | "check_in_overdue" | "expired" | "wrong_device";
  /** true = the program should switch off changes (reading and exporting stay possible). */
  restricted: boolean;
  maintenanceActive: boolean;
  message: string;
  daysLeft: number | null;
};

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const DAY = 86_400_000;

/** A new key pair as base64 text: the private key (keep it secret, on the server only) and the public key (goes in the installer). */
export function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  return { privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"), publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}
const privateOf = (b64: string) => crypto.createPrivateKey({ key: Buffer.from(b64, "base64"), format: "der", type: "pkcs8" });
const publicOf = (b64: string) => crypto.createPublicKey({ key: Buffer.from(b64, "base64"), format: "der", type: "spki" });
export const publicKeyFromPrivate = (privateB64: string) => crypto.createPublicKey(privateOf(privateB64)).export({ type: "spki", format: "der" }).toString("base64");

export function signLicence(payload: LicencePayload, privateKeyB64: string): LicenceFile {
  const text = b64u(JSON.stringify(payload));
  return { payload: text, signature: b64u(crypto.sign(null, Buffer.from(text), privateOf(privateKeyB64))) };
}

/** The licence details if the signature is genuine for this public key, otherwise null. The signature is checked BEFORE the payload is parsed. */
export function verifyFile(file: unknown, publicKeyB64: string): LicencePayload | null {
  try {
    if (!file || typeof file !== "object") return null;
    const { payload, signature } = file as Record<string, unknown>;
    if (typeof payload !== "string" || typeof signature !== "string" || payload.length > 20_000) return null;
    if (!crypto.verify(null, Buffer.from(payload), publicOf(publicKeyB64), Buffer.from(signature, "base64url"))) return null;
    const p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as LicencePayload;
    return p && p.v === 1 && typeof p.licenceId === "string" && typeof p.deviceId === "string" ? p : null;
  } catch { return null; }
}

/** What the installed program should do right now with a verified licence, on this device, at this moment. */
export function licenceState(p: LicencePayload, deviceId: string, now = new Date()): LicenceState {
  const maintenanceActive = p.maintenanceUntil ? new Date(p.maintenanceUntil) > now : false;
  const sameDevice = p.deviceId.length === deviceId.length && crypto.timingSafeEqual(Buffer.from(p.deviceId), Buffer.from(deviceId));
  if (!sameDevice) return { state: "wrong_device", restricted: true, maintenanceActive, message: "This licence belongs to a different computer.", daysLeft: null };
  if (p.termEndsAt && new Date(p.termEndsAt) <= now) return { state: "expired", restricted: true, maintenanceActive, message: "This licence has ended. You can still view and export your data. Contact nexaPOS to renew.", daysLeft: 0 };
  const validUntil = new Date(p.validUntil);
  const daysLeft = Math.ceil((validUntil.getTime() - now.getTime()) / DAY);
  if (now <= validUntil) return { state: "valid", restricted: false, maintenanceActive, message: "Licence is valid.", daysLeft };
  const hardStop = new Date(validUntil.getTime() + p.graceDays * DAY);
  if (now <= hardStop) return { state: "check_in_due", restricted: false, maintenanceActive, message: `Please connect to the internet so the licence can be checked. Changes switch off in ${Math.ceil((hardStop.getTime() - now.getTime()) / DAY)} day(s).`, daysLeft: 0 };
  return { state: "check_in_overdue", restricted: true, maintenanceActive, message: "The licence could not be checked in time. You can still view and export your data. Connect to the internet to continue.", daysLeft: 0 };
}
