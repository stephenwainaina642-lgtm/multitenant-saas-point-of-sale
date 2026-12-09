import crypto from "node:crypto";
import type { Prisma } from "../generated/prisma/client.js";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { requirePublicId } from "../lib/public-id.js";
import { isModule, MODULES } from "../lib/packages.js";
import { publicKeyFromPrivate, signLicence, type LicenceFile, type LicencePayload } from "../lib/licence.js";

/**
 * Issuing, re-issuing and revoking licences for local installs, and the check-in a connected install makes.
 * Signing needs LICENSE_SIGNING_KEY on the server (made once with scripts/licence-keygen.mjs). Without it nothing can be
 * issued, and the screen says so. Cloud customers are not affected by any of this.
 */
const DAY = 86_400_000;

export function signingKey(): string | null {
  const k = process.env.LICENSE_SIGNING_KEY?.trim();
  if (!k) return null;
  try { publicKeyFromPrivate(k); return k; } catch { return null; }
}
export const signingStatus = () => { const k = signingKey(); return { configured: k !== null, publicKey: k ? publicKeyFromPrivate(k) : null }; };
const needKey = () => { const k = signingKey(); if (!k) throw new AppError(409, "Licence signing is not set up on the server yet. Make the key with scripts/licence-keygen.mjs and set LICENSE_SIGNING_KEY."); return k; };

type Row = NonNullable<Awaited<ReturnType<typeof prisma.platformLicence.findFirst>>>;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * strict_modules is read and written in plain SQL (it is not in the generated client): true means "exactly the modules listed",
 * false means an older licence that also keeps the features that used to be core. Every licence made or changed from now on is strict.
 */
const strictOf = async (id: bigint) => (await prisma.$queryRaw<{ s: boolean }[]>`select strict_modules as s from platform_licences where id = ${id}`)[0]?.s === true;

export function buildFile(l: Row, strict: boolean, now = new Date()): LicenceFile {
  const payload: LicencePayload = {
    v: 1, licenceId: l.publicId, customer: l.customerName, plan: l.planName, kind: l.kind as "perpetual" | "term", deviceId: l.deviceId, modules: l.modules, ...(strict ? { strictModules: true } : {}),
    limits: { employees: l.maxEmployees, branches: l.maxBranches, terminals: l.maxTerminals },
    issuedAt: now.toISOString(), termEndsAt: iso(l.termEndsAt), maintenanceUntil: iso(l.maintenanceUntil),
    validUntil: new Date(now.getTime() + l.offlineDays * DAY).toISOString(), graceDays: l.graceDays,
  };
  return signLicence(payload, needKey());
}

const format = (l: Row, strict: boolean) => ({
  id: l.publicId, customer: l.customerName, plan: l.planName, kind: l.kind, status: l.status, deviceId: l.deviceId, deviceLabel: l.deviceLabel, modules: l.modules, strictModules: strict,
  limits: { employees: l.maxEmployees, branches: l.maxBranches, terminals: l.maxTerminals }, termEndsAt: l.termEndsAt, maintenanceUntil: l.maintenanceUntil,
  offlineDays: l.offlineDays, graceDays: l.graceDays, lastCheckInAt: l.lastCheckInAt, checkInCount: l.checkInCount, revokedAt: l.revokedAt, revokeReason: l.revokeReason, createdAt: l.createdAt,
});

// ---- input checks
const text = (v: unknown, label: string, min: number, max: number) => {
  const t = typeof v === "string" ? v.trim() : "";
  if (t.length < min || t.length > max) throw new AppError(400, `${label} must be ${min === 1 ? "filled in" : `at least ${min} characters`} and at most ${max}`);
  return t;
};
const optText = (v: unknown, label: string, max: number) => (v === undefined || v === null || String(v).trim() === "" ? null : text(v, label, 1, max));
const deviceCode = (v: unknown) => {
  const t = typeof v === "string" ? v.trim() : "";
  if (!/^[A-Za-z0-9-]{16,64}$/.test(t)) throw new AppError(400, "The device code must be 16 to 64 letters, numbers or dashes, exactly as the installer shows it");
  return t;
};
const date = (v: unknown, label: string) => {
  if (v === undefined || v === null || v === "") return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new AppError(400, `${label} is not a valid date`);
  return d;
};
const limit = (v: unknown, label: string) => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 100_000) throw new AppError(400, `${label} must be a whole number from 1 up, or left empty for no limit`);
  return n;
};
const days = (v: unknown, label: string, min: number, max: number, dflt: number) => {
  if (v === undefined || v === null || v === "") return dflt;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new AppError(400, `${label} must be a whole number from ${min} to ${max}`);
  return n;
};
const moduleList = (v: unknown) => {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || !v.every(isModule)) throw new AppError(400, `Modules must be chosen from: ${MODULES.join(", ")}`);
  return [...new Set(v as string[])];
};

const event = (tx: Prisma.TransactionClient, licenceId: bigint, adminId: bigint | null, name: string, details: object = {}) =>
  tx.platformLicenceEvent.create({ data: { licenceId, adminId, event: name, details: details as object } });

async function byPublicId(idText: string) {
  const l = await prisma.platformLicence.findUnique({ where: { publicId: requirePublicId(idText, "A valid licence ID is required") } });
  if (!l) throw new AppError(404, "Licence not found");
  return l;
}
const clashMessage = "Another active licence already uses that device. Revoke it first, or check the device code.";
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) { if ((e as { code?: string }).code === "P2002") throw new AppError(409, clashMessage); throw e; }
}

// ---- Super Admin

export async function issueLicence(adminId: bigint, body: Record<string, unknown>) {
  needKey();
  const kind = body.kind === "term" ? "term" : body.kind === undefined || body.kind === "perpetual" ? "perpetual" : null;
  if (!kind) throw new AppError(400, "Kind must be perpetual or term");
  const termEndsAt = date(body.termEndsAt, "The end date");
  if (kind === "term" && (!termEndsAt || termEndsAt <= new Date())) throw new AppError(400, "A term licence needs an end date in the future");
  let plan: { name: string; modules: string[]; maxEmployees: number | null; maxBranches: number | null } | null = null;
  if (body.planId) {
    const p = await prisma.platformPlan.findUnique({ where: { publicId: requirePublicId(body.planId, "A valid plan ID is required") } });
    if (!p) throw new AppError(404, "Plan not found");
    plan = { name: p.name, modules: p.modules, maxEmployees: p.maxEmployees, maxBranches: p.maxBranches };
  }
  const data = {
    customerName: text(body.customerName, "Customer name", 1, 255), planName: plan?.name ?? optText(body.planName, "Plan name", 120), kind,
    deviceId: deviceCode(body.deviceId), deviceLabel: optText(body.deviceLabel, "Device label", 120),
    modules: moduleList(body.modules) ?? plan?.modules ?? [],
    maxEmployees: body.maxEmployees !== undefined ? limit(body.maxEmployees, "Staff limit") : plan?.maxEmployees ?? null,
    maxBranches: body.maxBranches !== undefined ? limit(body.maxBranches, "Branch limit") : plan?.maxBranches ?? null,
    maxTerminals: limit(body.maxTerminals, "Terminal limit"),
    termEndsAt: kind === "term" ? termEndsAt : null, maintenanceUntil: date(body.maintenanceUntil, "The maintenance date"),
    offlineDays: days(body.offlineDays, "Offline days", 1, 365, 30), graceDays: days(body.graceDays, "Grace days", 0, 90, 14), createdBy: adminId,
  };
  const row = await guarded(() => prisma.$transaction(async (tx) => {
    const l = await tx.platformLicence.create({ data });
    await tx.$executeRaw`update platform_licences set strict_modules = true where id = ${l.id}`;
    await event(tx, l.id, adminId, "issued", { customer: l.customerName, kind: l.kind, device: l.deviceId });
    await tx.platformAuditLog.create({ data: { adminId, action: "licence.issue", reason: `Issued a ${l.kind} licence to ${l.customerName}`, details: { licence: l.publicId } } });
    return l;
  }));
  return { licence: format(row, true), file: buildFile(row, true) };
}

export async function listLicences() {
  const strict = new Set((await prisma.$queryRaw<{ id: bigint }[]>`select id from platform_licences where strict_modules`).map((r) => r.id));
  return (await prisma.platformLicence.findMany({ orderBy: { createdAt: "desc" }, take: 500 })).map((l) => format(l, strict.has(l.id)));
}

export async function licenceDetail(idText: string) {
  const l = await byPublicId(idText);
  const events = await prisma.platformLicenceEvent.findMany({ where: { licenceId: l.id }, orderBy: { createdAt: "desc" }, take: 50 });
  return { ...format(l, await strictOf(l.id)), events: events.map((e) => ({ event: e.event, details: e.details, at: e.createdAt })) };
}

/** A fresh signed file for the current terms (for example after changing a limit, or if the customer lost the file). */
export async function downloadFile(adminId: bigint, idText: string) {
  const l = await byPublicId(idText);
  if (l.status === "revoked") throw new AppError(409, "This licence was revoked, so no file is issued");
  const strict = await strictOf(l.id);
  const file = buildFile(l, strict);
  await prisma.platformLicenceEvent.create({ data: { licenceId: l.id, adminId, event: "file_downloaded", details: {} } });
  return { licence: format(l, strict), file };
}

export async function revokeLicence(adminId: bigint, idText: string, reason: unknown) {
  const l = await byPublicId(idText);
  const why = text(reason, "The reason", 3, 300);
  if (l.status === "revoked") throw new AppError(409, "This licence is already revoked");
  const row = await prisma.$transaction(async (tx) => {
    const u = await tx.platformLicence.update({ where: { id: l.id }, data: { status: "revoked", revokedAt: new Date(), revokeReason: why, updatedAt: new Date() } });
    await event(tx, l.id, adminId, "revoked", { reason: why });
    await tx.platformAuditLog.create({ data: { adminId, action: "licence.revoke", reason: why, details: { licence: l.publicId, customer: l.customerName } } });
    return u;
  });
  return format(row, await strictOf(row.id));
}

/** The customer replaced their computer: point the licence at the new device code. The old device stops passing the check. */
export async function rebindDevice(adminId: bigint, idText: string, body: Record<string, unknown>) {
  const l = await byPublicId(idText);
  if (l.status === "revoked") throw new AppError(409, "This licence was revoked");
  const newId = deviceCode(body.deviceId);
  const why = text(body.reason, "The reason", 3, 300);
  if (newId === l.deviceId) throw new AppError(400, "That is already the device on this licence");
  const row = await guarded(() => prisma.$transaction(async (tx) => {
    const u = await tx.platformLicence.update({ where: { id: l.id }, data: { deviceId: newId, deviceLabel: optText(body.deviceLabel, "Device label", 120) ?? l.deviceLabel, updatedAt: new Date() } });
    await event(tx, l.id, adminId, "rebound", { from: l.deviceId, to: newId, reason: why });
    await tx.platformAuditLog.create({ data: { adminId, action: "licence.rebind", reason: why, details: { licence: l.publicId } } });
    return u;
  }));
  const strictR = await strictOf(row.id);
  return { licence: format(row, strictR), file: buildFile(row, strictR) };
}

export async function updateLicence(adminId: bigint, idText: string, body: Record<string, unknown>) {
  const l = await byPublicId(idText);
  if (l.status === "revoked") throw new AppError(409, "This licence was revoked");
  const d: Prisma.PlatformLicenceUncheckedUpdateInput = { updatedAt: new Date() };
  if (body.termEndsAt !== undefined) { if (l.kind !== "term") throw new AppError(400, "Only a term licence has an end date"); const t = date(body.termEndsAt, "The end date"); if (!t) throw new AppError(400, "A term licence needs an end date"); d.termEndsAt = t; }
  if (body.maintenanceUntil !== undefined) d.maintenanceUntil = date(body.maintenanceUntil, "The maintenance date");
  if (body.maxEmployees !== undefined) d.maxEmployees = limit(body.maxEmployees, "Staff limit");
  if (body.maxBranches !== undefined) d.maxBranches = limit(body.maxBranches, "Branch limit");
  if (body.maxTerminals !== undefined) d.maxTerminals = limit(body.maxTerminals, "Terminal limit");
  if (body.modules !== undefined) d.modules = moduleList(body.modules) ?? [];
  if (body.offlineDays !== undefined) d.offlineDays = days(body.offlineDays, "Offline days", 1, 365, 30);
  if (body.graceDays !== undefined) d.graceDays = days(body.graceDays, "Grace days", 0, 90, 14);
  if (body.deviceLabel !== undefined) d.deviceLabel = optText(body.deviceLabel, "Device label", 120);
  if (Object.keys(d).length === 1) throw new AppError(400, "Nothing to change");
  const row = await prisma.$transaction(async (tx) => {
    const u = await tx.platformLicence.update({ where: { id: l.id }, data: d });
    if (body.modules !== undefined) await tx.$executeRaw`update platform_licences set strict_modules = true where id = ${l.id}`; // chosen module by module from now on
    await event(tx, l.id, adminId, "updated", { changed: Object.keys(d).filter((k) => k !== "updatedAt") });
    await tx.platformAuditLog.create({ data: { adminId, action: "licence.update", reason: `Changed the licence of ${l.customerName}`, details: { licence: l.publicId } } });
    return u;
  });
  const strictU = await strictOf(row.id);
  return { licence: format(row, strictU), file: buildFile(row, strictU) };
}

// ---- the installed program, when it is online

/**
 * Public. The install sends its licence ID and device code and gets a fresh file (a new offline window) or the news
 * that the licence is revoked. Unknown IDs and wrong device codes get the SAME answer, so the endpoint cannot be used
 * to find out which licences exist.
 */
export async function checkIn(licenceId: unknown, device: unknown) {
  const notFound = new AppError(404, "This licence could not be found for this device");
  const idText = typeof licenceId === "string" ? licenceId : "";
  const dev = typeof device === "string" ? device.trim() : "";
  if (!/^[0-9a-fA-F-]{36}$/.test(idText) || !/^[A-Za-z0-9-]{16,64}$/.test(dev)) throw notFound;
  const l = await prisma.platformLicence.findUnique({ where: { publicId: idText.toLowerCase() } });
  if (!l) throw notFound;
  const same = l.deviceId.length === dev.length && crypto.timingSafeEqual(Buffer.from(l.deviceId), Buffer.from(dev));
  if (!same) { await prisma.platformLicenceEvent.create({ data: { licenceId: l.id, adminId: null, event: "check_in_refused", details: { reason: "device code does not match" } } }); throw notFound; }
  if (l.status === "revoked") { await prisma.platformLicenceEvent.create({ data: { licenceId: l.id, adminId: null, event: "check_in_refused", details: { reason: "revoked" } } }); return { status: "revoked" as const, message: "This licence has been withdrawn. Please contact nexaPOS." }; }
  const now = new Date();
  const [u] = await prisma.$transaction([
    prisma.platformLicence.update({ where: { id: l.id }, data: { lastCheckInAt: now, checkInCount: { increment: 1 } } }),
    prisma.platformLicenceEvent.create({ data: { licenceId: l.id, adminId: null, event: "checked_in", details: {} } }),
  ]);
  return { status: "active" as const, file: buildFile(u, await strictOf(u.id), now) };
}
