import { FORMERLY_CORE } from "./packages.js";
import fs from "node:fs";
import path from "node:path";
import { licenceState, verifyFile, type LicenceFile, type LicencePayload } from "./licence.js";

/**
 * Licence enforcement for the offline shop server (LOCAL_SERVER=1). The cloud service never uses this.
 *
 * - No LICENCE_PUBLIC_KEY in the installer  -> licensing is not enforced (the owner's own test builds).
 * - No licence file                         -> a trial from the first start (LICENCE_TRIAL_DAYS, default 14), then read-only.
 * - A signed licence for THIS computer       -> licence.ts rules: offline window, grace days, term end.
 * - Revoked (reported by a check-in)         -> read-only until a different, valid licence is installed.
 * - Clock set back by more than a day        -> read-only (the newest date ever seen is remembered).
 * "Read-only" always means: viewing and exporting keep working, nothing is ever deleted.
 */
export type LocalState = "not_enforced" | "trial" | "trial_ended" | "valid" | "check_in_due" | "check_in_overdue" | "expired" | "wrong_device" | "revoked" | "clock_tampered" | "invalid";
export type LocalStatus = {
  local: true; enforced: boolean; state: LocalState; restricted: boolean; message: string; daysLeft: number | null;
  deviceId: string; customer: string | null; plan: string | null; licenceId: string | null; kind: string | null;
  limits: { employees: number | null; branches: number | null; terminals: number | null } | null;
  modules: string[]; strictModules: boolean; termEndsAt: string | null; maintenanceActive: boolean;
};
export type PersistedState = { firstSeen?: string; lastSeen?: string; revokedLicenceIds?: string[] };
export type LocalInput = { publicKey: string | null; file: unknown | null; deviceId: string; persisted: PersistedState; trialDays: number };

const DAY = 86_400_000;
const blank = (deviceId: string): Omit<LocalStatus, "enforced" | "state" | "restricted" | "message" | "daysLeft"> => ({
  local: true, deviceId, customer: null, plan: null, licenceId: null, kind: null, limits: null, modules: [], strictModules: false, termEndsAt: null, maintenanceActive: false });

/** Pure: what the shop server should do right now. */
export function evaluateLocal(i: LocalInput, now = new Date()): { status: LocalStatus; touchFirstSeen: boolean } {
  const b = blank(i.deviceId);
  const firstSeen = i.persisted.firstSeen ? new Date(i.persisted.firstSeen) : null;
  const touchFirstSeen = !firstSeen;
  if (!i.publicKey) return { touchFirstSeen, status: { ...b, enforced: false, state: "not_enforced", restricted: false, message: "Licensing is not switched on for this install.", daysLeft: null } };

  const lastSeen = i.persisted.lastSeen ? new Date(i.persisted.lastSeen) : null;
  if (lastSeen && lastSeen.getTime() - now.getTime() > DAY) {
    return { touchFirstSeen, status: { ...b, enforced: true, state: "clock_tampered", restricted: true, daysLeft: null, message: "This computer's date was set back. Correct the date and time. You can still view and export your data." } };
  }

  let p: LicencePayload | null = null;
  if (i.file != null) {
    p = verifyFile(i.file, i.publicKey);
    if (!p) return { touchFirstSeen, status: { ...b, enforced: true, state: "invalid", restricted: true, daysLeft: null, message: "The licence file is not genuine. Install the file nexaPOS sent you. You can still view and export your data." } };
  }

  if (!p) {
    const start = firstSeen ?? now;
    const left = Math.ceil((start.getTime() + i.trialDays * DAY - now.getTime()) / DAY);
    if (left > 0) return { touchFirstSeen, status: { ...b, enforced: true, state: "trial", restricted: false, daysLeft: left, message: `Trial: ${left} day(s) left. Install your licence to keep working.` } };
    return { touchFirstSeen, status: { ...b, enforced: true, state: "trial_ended", restricted: true, daysLeft: 0, message: "The trial has ended and no licence is installed. You can still view and export your data. Contact nexaPOS to buy a licence." } };
  }

  const detail = { licenceId: p.licenceId, customer: p.customer, plan: p.plan, kind: p.kind, limits: p.limits, modules: p.modules, strictModules: p.strictModules === true, termEndsAt: p.termEndsAt };
  if ((i.persisted.revokedLicenceIds ?? []).includes(p.licenceId)) {
    return { touchFirstSeen, status: { ...b, ...detail, enforced: true, state: "revoked", restricted: true, daysLeft: 0, maintenanceActive: false, message: "This licence was withdrawn. You can still view and export your data. Please contact nexaPOS." } };
  }
  const s = licenceState(p, i.deviceId, now);
  const map: Record<string, LocalState> = { valid: "valid", check_in_due: "check_in_due", check_in_overdue: "check_in_overdue", expired: "expired", wrong_device: "wrong_device" };
  return { touchFirstSeen, status: { ...b, ...detail, enforced: true, state: map[s.state] ?? "invalid", restricted: s.restricted, message: s.message, daysLeft: s.daysLeft, maintenanceActive: s.maintenanceActive } };
}

/** Which requests a read-only install still accepts: signing in/out and installing a licence. Everything else that changes data is refused. */
export function localMayProceed(method: string, url: string): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  return url.startsWith("/api/local-licence") || url.startsWith("/api/local-recovery") || url.startsWith("/api/auth/login") || url.startsWith("/api/auth/logout");
}

// ---------- files and cache (used by the running server) ----------
export type LocalConfig = { publicKey: string | null; dir: string; deviceId: string; trialDays: number; checkInUrl: string | null };
export function localConfig(env: NodeJS.ProcessEnv = process.env): LocalConfig {
  return {
    publicKey: (env.LICENCE_PUBLIC_KEY ?? "").trim() || null,
    dir: (env.LICENCE_DIR ?? "").trim() || path.resolve("licence"),
    deviceId: (env.DEVICE_ID ?? "").trim(),
    trialDays: Number(env.LICENCE_TRIAL_DAYS) || 14,
    checkInUrl: (env.LICENCE_CHECKIN_URL ?? "").trim() || null,
  };
}
const fileOf = (c: LocalConfig) => path.join(c.dir, "licence.json");
const stateOf = (c: LocalConfig) => path.join(c.dir, "licence-state.json");
const readJson = (f: string): any => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const writeJson = (f: string, v: unknown) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + ".tmp"; fs.writeFileSync(t, JSON.stringify(v)); fs.renameSync(t, f); };

let cache: { at: number; status: LocalStatus } | null = null;
export function resetLocalCache() { cache = null; }

export function currentLocalStatus(c: LocalConfig = localConfig(), now = new Date()): LocalStatus {
  if (cache && now.getTime() - cache.at < 10_000 && now.getTime() >= cache.at) return cache.status;
  const persisted: PersistedState = readJson(stateOf(c)) ?? {};
  const { status, touchFirstSeen } = evaluateLocal({ publicKey: c.publicKey, file: readJson(fileOf(c)), deviceId: c.deviceId, persisted, trialDays: c.trialDays }, now);
  // Remember the first start and the newest date seen (only moves forward), so a set-back clock is noticed.
  const newestSeen = persisted.lastSeen && new Date(persisted.lastSeen) > now ? persisted.lastSeen : now.toISOString();
  if (touchFirstSeen || newestSeen !== persisted.lastSeen) {
    try { writeJson(stateOf(c), { ...persisted, firstSeen: persisted.firstSeen ?? now.toISOString(), lastSeen: newestSeen }); } catch { /* read-only folder: try again later */ }
  }
  cache = { at: now.getTime(), status };
  return status;
}

/** Installs a licence file after checking it is genuine and for this computer. Throws a message the owner can act on. */
export function installLicence(file: unknown, c: LocalConfig = localConfig()): LocalStatus {
  if (!c.publicKey) throw new Error("Licensing is not switched on for this install.");
  const p = verifyFile(file, c.publicKey);
  if (!p) throw new Error("This is not a genuine nexaPOS licence file.");
  if (p.deviceId !== c.deviceId) throw new Error(`This licence is for a different computer. This computer's device code is ${c.deviceId}. Ask nexaPOS to issue the licence for this code.`);
  writeJson(fileOf(c), file as LicenceFile);
  resetLocalCache();
  return currentLocalStatus(c);
}

/** Asks the nexaPOS server for a fresh licence file. Needs internet; the shop works without it until the offline window ends. */
export async function checkInNow(c: LocalConfig = localConfig(), doFetch: typeof fetch = fetch): Promise<{ ok: boolean; message: string }> {
  const cur = readJson(fileOf(c));
  const p = cur && c.publicKey ? verifyFile(cur, c.publicKey) : null;
  if (!p) return { ok: false, message: "No licence is installed." };
  if (!c.checkInUrl) return { ok: false, message: "No check-in address is set." };
  let body: any;
  try {
    const res = await doFetch(c.checkInUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ licenceId: p.licenceId, deviceId: c.deviceId }), signal: AbortSignal.timeout(15_000) });
    if (res.status === 404) return { ok: false, message: "nexaPOS does not recognise this licence for this computer." };
    if (!res.ok) return { ok: false, message: `The licence server answered ${res.status}.` };
    body = await res.json();
  } catch { return { ok: false, message: "Could not reach the licence server. Check the internet connection." }; }
  const data = body?.data;
  if (data?.status === "revoked") {
    const st: PersistedState = readJson(stateOf(c)) ?? {};
    writeJson(stateOf(c), { ...st, revokedLicenceIds: [...new Set([...(st.revokedLicenceIds ?? []), p.licenceId])] });
    resetLocalCache();
    return { ok: false, message: String(data.message ?? "This licence has been withdrawn.") };
  }
  const fresh = verifyFile(data?.file, c.publicKey!);
  if (!fresh || fresh.licenceId !== p.licenceId || fresh.deviceId !== c.deviceId) return { ok: false, message: "The licence server sent an unusable answer. Nothing was changed." };
  writeJson(fileOf(c), data.file);
  resetLocalCache();
  return { ok: true, message: "Licence checked." };
}

/** The genuine, enforced licence of this offline install, or null (cloud, licensing off, no/withdrawn licence). */
function genuineStatus(): LocalStatus | null {
  if (process.env.LOCAL_SERVER !== "1") return null;
  const s = currentLocalStatus();
  if (!s.enforced || !s.limits || !s.licenceId || s.state === "revoked" || s.state === "invalid") return null;
  return s;
}

/** Plan limits from the licence for the entitlement check. Null in the cloud, when not enforced, or when no genuine licence is installed. */
export function localLicenceLimits(): { employees: number | null; branches: number | null; plan: string } | null {
  const s = genuineStatus();
  return s && s.limits ? { employees: s.limits.employees, branches: s.limits.branches, plan: s.plan ?? "licence" } : null;
}

/**
 * Optional modules the licence includes. Null means "no restriction": the cloud, no genuine licence, or a licence that
 * lists no modules (so an older licence never switches features off by surprise).
 */
export function localLicenceModules(): string[] | null {
  const s = genuineStatus();
  return s && s.modules.length > 0 ? s.modules : null;
}
export const licenceAllowsModule = (name: string): boolean => {
  // Older licences predate these modules and never listed them, so they keep them. A licence sold by module (strict) means exactly its list.
  if ((FORMERLY_CORE as string[]).includes(name) && !genuineStatus()?.strictModules) return true;
  const list = localLicenceModules();
  return !list || list.includes(name);
};

// Terminals: a till is a browser or PC that has used the shop server in the last 15 minutes (it identifies itself with a
// random id it keeps). Counted in memory, so no database change; a restart or 15 idle minutes frees the place.
const TILL_IDLE_MS = 15 * 60_000;
const tills = new Map<string, number>();
export const resetTills = () => tills.clear();

/** Registers activity from a till. Refuses a NEW till only when the licence's terminal limit is already used up. */
export function checkTill(id: string, now = Date.now()): { ok: true } | { ok: false; limit: number; plan: string } {
  const s = genuineStatus();
  const limit = s?.limits?.terminals ?? null;
  if (!s || limit == null) return { ok: true };
  for (const [k, at] of tills) if (now - at > TILL_IDLE_MS) tills.delete(k);
  if (!tills.has(id) && tills.size >= limit) return { ok: false, limit, plan: s.plan ?? "licence" };
  tills.set(id, now);
  return { ok: true };
}
