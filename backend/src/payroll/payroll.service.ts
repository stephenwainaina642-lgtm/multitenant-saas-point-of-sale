import crypto from "node:crypto";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { statutory } from "./statutory.js";
import { b2cPayment, darajaCheck, type DarajaCreds } from "../modules/integrations/providers/mpesa/daraja.js";
import { decryptCredential, encryptCredential, encryptionReady } from "../modules/integrations/encryption.js";

/**
 * Payroll and salary payouts. Money leaves only through payRun / payItem, which need the owner's payout PIN, and only
 * within the per-payment and daily limits. An item is claimed ("processing", with its own originator id) BEFORE Safaricom
 * is called and is never sent twice: an unclear outcome becomes "unknown" and waits for the result callback or a manual decision.
 */
const num = (v: unknown) => Number(v ?? 0);
const r2 = (n: number) => Math.round(n * 100) / 100;
const lock = (businessId: bigint) => `payroll:${businessId}`;

export function normalisePhone(raw: unknown): string | null {
  const d = String(raw ?? "").replace(/[\s\-()]/g, "").replace(/^\+/, "");
  const m = d.match(/^(?:254|0)?([17]\d{8})$/);
  return m ? `254${m[1]}` : null;
}

// ---------------- settings, PIN ----------------
type SettingsRow = {
  environment: string; b2c_shortcode: string | null; b2c_initiator: string | null; secrets: Record<string, { ciphertext: string; keyVersion: number }>;
  b2c_enabled: boolean; pin_hash: string | null; pin_failures: number; pin_locked_until: Date | null; daily_limit: number; per_payment_limit: number;
  callback_token: string; settings_version: number;
};
async function settingsRow(businessId: bigint): Promise<SettingsRow> {
  await prisma.$executeRaw`insert into payroll_settings (business_id, callback_token) values (${businessId}, ${crypto.randomBytes(24).toString("hex")}) on conflict (business_id) do nothing`;
  const [r] = await prisma.$queryRaw<SettingsRow[]>`select environment, b2c_shortcode, b2c_initiator, secrets, b2c_enabled, pin_hash, pin_failures, pin_locked_until, daily_limit::float8 as daily_limit, per_payment_limit::float8 as per_payment_limit, callback_token, settings_version from payroll_settings where business_id = ${businessId}`;
  return r!;
}
const hashPin = (pin: string) => { const salt = crypto.randomBytes(16).toString("hex"); return `${salt}:${crypto.scryptSync(pin, salt, 32).toString("hex")}`; };
const pinOk = (pin: string, stored: string) => {
  const [salt, h] = stored.split(":");
  if (!salt || !h) return false;
  const a = crypto.scryptSync(pin, salt, 32), b = Buffer.from(h, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const PIN_FORMAT = /^\d{6}$/;

/** Checks the payout PIN. Five wrong tries lock payouts for 15 minutes. */
export async function verifyPin(businessId: bigint, pin: unknown): Promise<void> {
  const s = await settingsRow(businessId);
  if (!s.pin_hash) throw new AppError(409, "Set a payout PIN first (Payroll → Payout settings).");
  if (s.pin_locked_until && s.pin_locked_until > new Date()) throw new AppError(429, "Too many wrong PINs. Payouts are locked for a few minutes.");
  if (typeof pin === "string" && PIN_FORMAT.test(pin) && pinOk(pin, s.pin_hash)) {
    if (s.pin_failures) await prisma.$executeRaw`update payroll_settings set pin_failures = 0, pin_locked_until = null where business_id = ${businessId}`;
    return;
  }
  const rows = await prisma.$queryRaw<{ pin_failures: number }[]>`update payroll_settings set pin_failures = pin_failures + 1, pin_locked_until = case when pin_failures + 1 >= 5 then now() + interval '15 minutes' else pin_locked_until end where business_id = ${businessId} returning pin_failures`;
  if ((rows[0]?.pin_failures ?? 0) >= 5) await prisma.$executeRaw`update payroll_settings set pin_failures = 0 where business_id = ${businessId}`;
  throw new AppError(403, "Wrong payout PIN.");
}

export async function getSettings(businessId: bigint) {
  const s = await settingsRow(businessId);
  return {
    environment: s.environment, shortcode: s.b2c_shortcode, initiator: s.b2c_initiator, enabled: s.b2c_enabled,
    hasPin: !!s.pin_hash, hasConsumerKey: !!s.secrets.consumerKey, hasConsumerSecret: !!s.secrets.consumerSecret, hasSecurityCredential: !!s.secrets.securityCredential,
    dailyLimit: s.daily_limit, perPaymentLimit: s.per_payment_limit,
    resultUrl: publicUrl(s.callback_token, "result"), timeoutUrl: publicUrl(s.callback_token, "timeout"),
    paidToday: await outToday(businessId),
  };
}
function publicUrl(token: string, kind: "result" | "timeout"): string | null {
  const base = (process.env.PUBLIC_API_URL || process.env.APP_URL || "").trim().replace(/\/+$/, "");
  return base.startsWith("https://") ? `${base}/api/payroll/callbacks/b2c/${kind}/${token}` : null;
}

export async function setPin(businessId: bigint, body: { pin?: unknown; currentPin?: unknown }) {
  if (typeof body.pin !== "string" || !PIN_FORMAT.test(body.pin)) throw new AppError(400, "The payout PIN must be exactly 6 digits.");
  const s = await settingsRow(businessId);
  if (s.pin_hash) await verifyPin(businessId, body.currentPin);
  await prisma.$executeRaw`update payroll_settings set pin_hash = ${hashPin(body.pin)}, pin_failures = 0, pin_locked_until = null, updated_at = now() where business_id = ${businessId}`;
}

export async function saveSettings(businessId: bigint, body: Record<string, unknown>) {
  const s = await settingsRow(businessId);
  if (s.pin_hash) await verifyPin(businessId, body.pin); // changing where money comes from, or how much, needs the PIN
  const env = body.environment === undefined ? s.environment : String(body.environment);
  if (env !== "sandbox" && env !== "production") throw new AppError(400, "Environment must be sandbox or production.");
  const shortcode = body.shortcode === undefined ? s.b2c_shortcode : String(body.shortcode).trim() || null;
  if (shortcode && !/^\d{5,7}$/.test(shortcode)) throw new AppError(400, "The B2C shortcode is 5 to 7 digits.");
  const initiator = body.initiator === undefined ? s.b2c_initiator : String(body.initiator).trim().slice(0, 60) || null;
  const daily = body.dailyLimit === undefined ? s.daily_limit : Number(body.dailyLimit);
  const per = body.perPaymentLimit === undefined ? s.per_payment_limit : Number(body.perPaymentLimit);
  if (!(daily > 0) || !(per > 0) || per > daily || daily > 10_000_000) throw new AppError(400, "Limits must be positive, and the per-payment limit cannot exceed the daily limit.");
  const secrets = { ...s.secrets };
  let credsChanged = env !== s.environment || shortcode !== s.b2c_shortcode;
  for (const name of ["consumerKey", "consumerSecret", "securityCredential"] as const) {
    const v = body[name];
    if (typeof v === "string" && v.trim()) {
      if (!encryptionReady()) throw new AppError(503, "Secure storage for credentials is not set up on the server.");
      secrets[name] = encryptCredential(v.trim(), { businessId, provider: "mpesa_b2c", name });
      credsChanged = true;
    }
  }
  let enabled = body.enabled === undefined ? s.b2c_enabled : body.enabled === true;
  if (enabled && !(shortcode && initiator && secrets.consumerKey && secrets.consumerSecret && secrets.securityCredential)) {
    throw new AppError(400, "Enter the shortcode, initiator name, consumer key, consumer secret and security credential before switching payouts on.");
  }
  if (credsChanged && body.enabled === undefined) enabled = false; // changed credentials must be tested and switched on again on purpose
  await prisma.$executeRaw`update payroll_settings set environment = ${env}, b2c_shortcode = ${shortcode}, b2c_initiator = ${initiator}, secrets = ${JSON.stringify(secrets)}::jsonb, b2c_enabled = ${enabled}, daily_limit = ${daily}, per_payment_limit = ${per}, settings_version = settings_version + ${credsChanged ? 1 : 0}, updated_at = now() where business_id = ${businessId}`;
  await audit(businessId, null, "payroll.settings", null, { environment: env, enabled, dailyLimit: daily, perPaymentLimit: per, credentialsChanged: credsChanged });
}

function credsOf(businessId: bigint, s: SettingsRow): { creds: DarajaCreds; initiator: string; securityCredential: string } {
  if (!s.b2c_shortcode || !s.b2c_initiator || !s.secrets.consumerKey || !s.secrets.consumerSecret || !s.secrets.securityCredential) throw new AppError(409, "Payout credentials are incomplete.");
  const dec = (name: "consumerKey" | "consumerSecret" | "securityCredential") => decryptCredential(s.secrets[name]!.ciphertext, s.secrets[name]!.keyVersion, { businessId, provider: "mpesa_b2c", name });
  return {
    creds: { environment: s.environment as "sandbox" | "production", consumerKey: dec("consumerKey"), consumerSecret: dec("consumerSecret"), passkey: "", shortcode: s.b2c_shortcode, cacheId: `b2c:${businessId}:${s.settings_version}` },
    initiator: s.b2c_initiator, securityCredential: dec("securityCredential"),
  };
}

export async function testConnection(businessId: bigint) {
  const { creds } = credsOf(businessId, await settingsRow(businessId));
  try { await darajaCheck(creds); } catch (e) { throw new AppError(502, (e as Error).message || "Could not reach Safaricom"); }
}

async function audit(businessId: bigint, userId: bigint | null, action: string, entityId: bigint | null, details: object) {
  await prisma.auditLog.create({ data: { businessId, userId, action, entity: "payroll", entityId, details } });
}

/** Money sent today (Nairobi day) through payouts: everything that left or may have left. */
async function outToday(businessId: bigint, db: Pick<typeof prisma, "$queryRaw"> = prisma): Promise<number> {
  const [r] = await db.$queryRaw<{ t: number }[]>`select coalesce(sum(net), 0)::float8 as t from payroll_items where business_id = ${businessId} and pay_method = 'b2c' and pay_status in ('processing','paid','unknown') and (initiated_at at time zone 'Africa/Nairobi')::date = (now() at time zone 'Africa/Nairobi')::date`;
  return r?.t ?? 0;
}

// ---------------- employees ----------------
const EMP = `public_id as "id", name, phone, monthly_salary::float8 as "monthlySalary", apply_statutory as "applyStatutory", kra_pin as "kraPin", is_active as "isActive", notes`;
export async function listEmployees(businessId: bigint) {
  return prisma.$queryRawUnsafe(`select ${EMP} from payroll_employees where business_id = $1 order by is_active desc, name`, businessId);
}
function empFields(b: Record<string, unknown>, partial: boolean) {
  const out: Record<string, unknown> = {};
  if (!partial || b.name !== undefined) { const n = String(b.name ?? "").trim(); if (!n || n.length > 120) throw new AppError(400, "Enter the employee's name."); out.name = n; }
  if (!partial || b.phone !== undefined) {
    const raw = String(b.phone ?? "").trim();
    if (raw) { const p = normalisePhone(raw); if (!p) throw new AppError(400, "Phone must be a Kenyan mobile number like 0712345678."); out.phone = p; } else out.phone = null;
  }
  if (!partial || b.monthlySalary !== undefined) { const m = Number(b.monthlySalary); if (!Number.isFinite(m) || m < 0 || m > 100_000_000) throw new AppError(400, "Enter a monthly salary."); out.monthly_salary = r2(m); }
  if (b.applyStatutory !== undefined) out.apply_statutory = b.applyStatutory === true;
  if (b.kraPin !== undefined) out.kra_pin = String(b.kraPin).trim().slice(0, 20) || null;
  if (b.notes !== undefined) out.notes = String(b.notes).trim().slice(0, 300) || null;
  if (b.isActive !== undefined) out.is_active = b.isActive === true;
  return out;
}
export async function createEmployee(businessId: bigint, userId: bigint, b: Record<string, unknown>) {
  const f = empFields(b, false);
  const [r] = await prisma.$queryRaw<{ id: bigint; public_id: string }[]>`insert into payroll_employees (business_id, name, phone, monthly_salary, apply_statutory, kra_pin, notes) values (${businessId}, ${f.name as string}, ${(f.phone ?? null) as string | null}, ${f.monthly_salary as number}, ${f.apply_statutory === false ? false : true}, ${(f.kra_pin ?? null) as string | null}, ${(f.notes ?? null) as string | null}) returning id, public_id`;
  await audit(businessId, userId, "payroll.employee.add", r!.id, { name: f.name, monthlySalary: f.monthly_salary });
  return r!.public_id;
}
export async function updateEmployee(businessId: bigint, userId: bigint, publicId: string, b: Record<string, unknown>) {
  const f = empFields(b, true);
  const [e] = await prisma.$queryRaw<{ id: bigint }[]>`select id from payroll_employees where business_id = ${businessId} and public_id::text = ${publicId}`;
  if (!e) throw new AppError(404, "Employee not found.");
  for (const [k, v] of Object.entries(f)) await prisma.$executeRawUnsafe(`update payroll_employees set ${k} = $1, updated_at = now() where id = $2`, v, e.id); // k comes from empFields only
  await audit(businessId, userId, "payroll.employee.edit", e.id, f);
}

// ---------------- runs ----------------
export function computePay(salary: number, allowances: number, applyStatutory: boolean, advances: number, other: number) {
  const st = applyStatutory ? statutory(salary + allowances) : { nssf: 0, shif: 0, housingLevy: 0, paye: 0, total: 0 };
  const net = Math.round(salary + allowances - st.total - advances - other);
  if (net < 0) throw new AppError(400, "Deductions are more than the pay.");
  return { nssf: st.nssf, shif: st.shif, housingLevy: st.housingLevy, paye: st.paye, net };
}

export async function createRun(businessId: bigint, userId: bigint, period: unknown) {
  if (typeof period !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new AppError(400, "Choose a month like 2027-01.");
  const emps = await prisma.$queryRaw<{ id: bigint; name: string; phone: string | null; salary: number; stat: boolean }[]>`select id, name, phone, monthly_salary::float8 as salary, apply_statutory as stat from payroll_employees where business_id = ${businessId} and is_active and monthly_salary > 0 order by name`;
  if (!emps.length) throw new AppError(400, "Add at least one employee with a salary first.");
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`select pg_advisory_xact_lock(hashtextextended(${lock(businessId)}, 0))`;
    const [dup] = await tx.$queryRaw<{ id: bigint }[]>`select id from payroll_runs where business_id = ${businessId} and period = ${period} and status <> 'cancelled'`;
    if (dup) throw new AppError(409, `There is already a payroll for ${period}. Open it, or cancel it first.`);
    const [run] = await tx.$queryRaw<{ id: bigint; public_id: string }[]>`insert into payroll_runs (business_id, period, created_by) values (${businessId}, ${period}, ${userId}) returning id, public_id`;
    for (const e of emps) {
      const c = computePay(e.salary, 0, e.stat, 0, 0);
      await tx.$executeRaw`insert into payroll_items (business_id, run_id, employee_id, employee_name, phone, gross, nssf, shif, housing_levy, paye, net) values (${businessId}, ${run!.id}, ${e.id}, ${e.name}, ${e.phone}, ${e.salary}, ${c.nssf}, ${c.shif}, ${c.housingLevy}, ${c.paye}, ${c.net})`;
    }
    await tx.auditLog.create({ data: { businessId, userId, action: "payroll.run.create", entity: "payroll", entityId: run!.id, details: { period, employees: emps.length } } });
    return run!.public_id;
  });
}

const ITEM = `i.public_id as "id", i.employee_name as "name", i.phone, i.gross::float8 as gross, i.allowances::float8 as allowances, i.nssf::float8 as nssf, i.shif::float8 as shif, i.housing_levy::float8 as "housingLevy", i.paye::float8 as paye, i.advances::float8 as advances, i.other_deductions::float8 as "otherDeductions", i.net::float8 as net, i.note, i.pay_status as "payStatus", i.pay_method as "payMethod", i.receipt, i.failure_reason as "failureReason", i.paid_at as "paidAt"`;
async function runRow(businessId: bigint, publicId: string) {
  const [r] = await prisma.$queryRaw<{ id: bigint; public_id: string; period: string; status: string; created_at: Date; approved_at: Date | null }[]>`select id, public_id, period, status, created_at, approved_at from payroll_runs where business_id = ${businessId} and public_id::text = ${publicId}`;
  if (!r) throw new AppError(404, "Payroll not found.");
  return r;
}
export async function listRuns(businessId: bigint) {
  return prisma.$queryRaw`select r.public_id as id, r.period, r.status, count(i.id)::int as employees, coalesce(sum(i.net), 0)::float8 as total, coalesce(sum(i.net) filter (where i.pay_status = 'paid'), 0)::float8 as paid from payroll_runs r left join payroll_items i on i.run_id = r.id where r.business_id = ${businessId} group by r.id order by r.period desc, r.id desc limit 60`;
}
export async function getRun(businessId: bigint, publicId: string) {
  const r = await runRow(businessId, publicId);
  const items = await prisma.$queryRawUnsafe(`select ${ITEM} from payroll_items i where i.run_id = $1 order by i.employee_name`, r.id);
  const [b] = await prisma.$queryRaw<{ name: string }[]>`select name from businesses where id = ${businessId}`;
  return { id: r.public_id, period: r.period, status: r.status, business: b?.name ?? "", approvedAt: r.approved_at, items };
}

export async function editItem(businessId: bigint, userId: bigint, runPublicId: string, itemPublicId: string, b: Record<string, unknown>) {
  const run = await runRow(businessId, runPublicId);
  if (run.status !== "draft") throw new AppError(409, "Only a draft payroll can be edited.");
  const [it] = await prisma.$queryRaw<{ id: bigint; gross: number; allowances: number; advances: number; other: number; stat: boolean }[]>`select i.id, i.gross::float8 as gross, i.allowances::float8 as allowances, i.advances::float8 as advances, i.other_deductions::float8 as other, e.apply_statutory as stat from payroll_items i join payroll_employees e on e.id = i.employee_id where i.run_id = ${run.id} and i.public_id::text = ${itemPublicId}`;
  if (!it) throw new AppError(404, "Payroll line not found.");
  const pick = (k: string, cur: number) => { if (b[k] === undefined) return cur; const v = Number(b[k]); if (!Number.isFinite(v) || v < 0 || v > 100_000_000) throw new AppError(400, "Amounts must be zero or more."); return r2(v); };
  const allowances = pick("allowances", it.allowances), advances = pick("advances", it.advances), other = pick("otherDeductions", it.other);
  const c = computePay(it.gross, allowances, it.stat, advances, other);
  const note = b.note === undefined ? undefined : String(b.note).trim().slice(0, 200) || null;
  await prisma.$executeRaw`update payroll_items set allowances = ${allowances}, advances = ${advances}, other_deductions = ${other}, nssf = ${c.nssf}, shif = ${c.shif}, housing_levy = ${c.housingLevy}, paye = ${c.paye}, net = ${c.net} where id = ${it.id}`;
  if (note !== undefined) await prisma.$executeRaw`update payroll_items set note = ${note} where id = ${it.id}`;
  await audit(businessId, userId, "payroll.item.edit", it.id, { allowances, advances, otherDeductions: other, net: c.net });
}

export async function approveRun(businessId: bigint, userId: bigint, runPublicId: string, pin: unknown) {
  await verifyPin(businessId, pin);
  const run = await runRow(businessId, runPublicId);
  const rows = await prisma.$queryRaw<{ id: bigint }[]>`update payroll_runs set status = 'approved', approved_by = ${userId}, approved_at = now(), updated_at = now() where id = ${run.id} and status = 'draft' returning id`;
  if (!rows.length) throw new AppError(409, "Only a draft payroll can be approved.");
  await audit(businessId, userId, "payroll.run.approve", run.id, { period: run.period });
}
export async function cancelRun(businessId: bigint, userId: bigint, runPublicId: string) {
  const run = await runRow(businessId, runPublicId);
  const [busy] = await prisma.$queryRaw<{ n: number }[]>`select count(*)::int as n from payroll_items where run_id = ${run.id} and pay_status in ('processing','paid','unknown')`;
  if (busy!.n > 0) throw new AppError(409, "Some salaries in this payroll are already paid or in progress, so it cannot be cancelled.");
  const rows = await prisma.$queryRaw<{ id: bigint }[]>`update payroll_runs set status = 'cancelled', updated_at = now() where id = ${run.id} and status <> 'cancelled' returning id`;
  if (!rows.length) throw new AppError(409, "This payroll is already cancelled.");
  await audit(businessId, userId, "payroll.run.cancel", run.id, { period: run.period });
}

// ---------------- paying ----------------
export type PayReport = { sent: number; skipped: { name: string; reason: string }[]; failed: { name: string; reason: string }[] };

/** Sends salaries by M-PESA for an approved payroll: every unpaid line, or only the given one. PIN required. */
export async function payRun(businessId: bigint, userId: bigint, runPublicId: string, pin: unknown, onlyItem?: string): Promise<PayReport> {
  await verifyPin(businessId, pin);
  const s = await settingsRow(businessId);
  if (!s.b2c_enabled) throw new AppError(409, "M-PESA salary payouts are switched off. Turn them on in Payout settings, or mark salaries as paid manually.");
  const url = { result: publicUrl(s.callback_token, "result"), timeout: publicUrl(s.callback_token, "timeout") };
  if (!url.result || !url.timeout) throw new AppError(503, "The server's public HTTPS address (PUBLIC_API_URL) is not set, so Safaricom cannot report payouts back.");
  const { creds, initiator, securityCredential } = credsOf(businessId, s);
  const run = await runRow(businessId, runPublicId);
  if (run.status !== "approved") throw new AppError(409, "Approve the payroll before paying it.");

  const report: PayReport = { sent: 0, skipped: [], failed: [] };
  // Claim, inside one lock, every line that may be sent now. Nothing is sent from inside the lock.
  const claimed = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`select pg_advisory_xact_lock(hashtextextended(${lock(businessId)}, 0))`;
    const lines = await tx.$queryRaw<{ id: bigint; name: string; phone: string | null; net: number; status: string }[]>`select id, employee_name as name, phone, net::float8 as net, pay_status as status from payroll_items where run_id = ${run.id} and pay_status in ('pending','failed') and (${onlyItem ?? null}::text is null or public_id::text = ${onlyItem ?? null}) order by employee_name`;
    let today = await outToday(businessId, tx);
    const out: { id: bigint; name: string; phone: string; net: number; originator: string }[] = [];
    for (const l of lines) {
      const skip = (reason: string) => report.skipped.push({ name: l.name, reason });
      if (!(l.net >= 1)) { skip("Nothing to pay"); continue; }
      if (!l.phone) { skip("No phone number"); continue; }
      if (l.net > s.per_payment_limit) { skip(`Above the per-payment limit of KSh ${s.per_payment_limit.toLocaleString("en-KE")}`); continue; }
      if (today + l.net > s.daily_limit) { skip(`Would pass today's limit of KSh ${s.daily_limit.toLocaleString("en-KE")}`); continue; }
      const originator = `NXP-${crypto.randomBytes(12).toString("hex")}`;
      await tx.$executeRaw`update payroll_items set pay_status = 'processing', pay_method = 'b2c', originator_id = ${originator}, conversation_id = null, failure_reason = null, initiated_at = now() where id = ${l.id}`;
      today += l.net;
      out.push({ id: l.id, name: l.name, phone: l.phone, net: l.net, originator });
    }
    return out;
  });

  for (const c of claimed) {
    const o = await b2cPayment(creds, {
      originatorId: c.originator, initiator, securityCredential, amountKes: Math.round(c.net), phone: c.phone,
      resultUrl: url.result, timeoutUrl: url.timeout, remarks: `Salary ${run.period}`, occasion: run.period,
    });
    if (o.kind === "accepted") {
      await prisma.$executeRaw`update payroll_items set conversation_id = ${o.conversationId} where id = ${c.id}`;
      report.sent++;
    } else if (o.kind === "rejected") {
      await prisma.$executeRaw`update payroll_items set pay_status = 'failed', failure_reason = ${o.message}, originator_id = null where id = ${c.id}`;
      report.failed.push({ name: c.name, reason: o.message });
    } else if (o.kind === "not_sent") {
      await prisma.$executeRaw`update payroll_items set pay_status = 'pending', pay_method = null, originator_id = null, initiated_at = null where id = ${c.id}`;
      report.failed.push({ name: c.name, reason: o.message });
    } else {
      await prisma.$executeRaw`update payroll_items set pay_status = 'unknown', failure_reason = ${o.message} where id = ${c.id}`;
      report.failed.push({ name: c.name, reason: `${o.message}. Check M-PESA before paying again.` });
    }
  }
  await audit(businessId, userId, "payroll.run.pay", run.id, { period: run.period, sent: report.sent, skipped: report.skipped.length, failed: report.failed.length, total: claimed.reduce((a, c) => a + c.net, 0) });
  return report;
}

/** The owner's own decision for a line (e.g. paid in cash, or checked M-PESA after an unclear result). PIN required. */
export async function markItem(businessId: bigint, userId: bigint, runPublicId: string, itemPublicId: string, body: { pin?: unknown; paid?: unknown; receipt?: unknown }) {
  await verifyPin(businessId, body.pin);
  const run = await runRow(businessId, runPublicId);
  if (run.status !== "approved") throw new AppError(409, "Approve the payroll first.");
  const receipt = typeof body.receipt === "string" ? body.receipt.trim().slice(0, 40) || null : null;
  const rows = body.paid === true
    ? await prisma.$queryRaw<{ id: bigint }[]>`update payroll_items set pay_status = 'paid', pay_method = coalesce(pay_method, 'manual'), paid_at = now(), receipt = coalesce(${receipt}, receipt), failure_reason = null where run_id = ${run.id} and public_id::text = ${itemPublicId} and pay_status in ('pending','failed','unknown','processing') returning id`
    : await prisma.$queryRaw<{ id: bigint }[]>`update payroll_items set pay_status = 'failed', failure_reason = 'Marked as not paid by the owner', originator_id = null where run_id = ${run.id} and public_id::text = ${itemPublicId} and pay_status in ('unknown','processing') returning id`;
  if (!rows.length) throw new AppError(409, "That line cannot be changed in its current state.");
  await audit(businessId, userId, body.paid === true ? "payroll.item.mark_paid" : "payroll.item.mark_failed", rows[0]!.id, { receipt });
}

// ---------------- Safaricom callbacks ----------------
/** Result of a payout. Matched by the business's secret token and the originator id we generated; settles only lines awaiting a result. */
export async function handleCallback(token: string, kind: "result" | "timeout", body: any): Promise<void> {
  if (!/^[0-9a-f]{48}$/.test(token)) return;
  const [b] = await prisma.$queryRaw<{ business_id: bigint }[]>`select business_id from payroll_settings where callback_token = ${token}`;
  if (!b) return;
  const r = body?.Result;
  const originator = typeof r?.OriginatorConversationID === "string" ? r.OriginatorConversationID : null;
  if (!originator) return;
  if (kind === "timeout") {
    await prisma.$executeRaw`update payroll_items set pay_status = 'unknown', failure_reason = 'Safaricom did not answer in time' where business_id = ${b.business_id} and originator_id = ${originator} and pay_status = 'processing'`;
    return;
  }
  const code = Number(r?.ResultCode);
  if (code === 0) {
    const params: { Key?: string; Value?: unknown }[] = Array.isArray(r?.ResultParameters?.ResultParameter) ? r.ResultParameters.ResultParameter : [];
    const receipt = String(params.find((p) => p.Key === "TransactionReceipt")?.Value ?? r?.TransactionID ?? "").slice(0, 40) || null;
    await prisma.$executeRaw`update payroll_items set pay_status = 'paid', paid_at = now(), receipt = ${receipt}, failure_reason = null where business_id = ${b.business_id} and originator_id = ${originator} and pay_status in ('processing','unknown')`;
  } else {
    const why = String(r?.ResultDesc ?? "Payment failed").slice(0, 180);
    await prisma.$executeRaw`update payroll_items set pay_status = 'failed', failure_reason = ${why}, originator_id = null where business_id = ${b.business_id} and originator_id = ${originator} and pay_status in ('processing','unknown')`;
  }
}

// ---------------- for the assistant ----------------
export async function payrollStatus(businessId: bigint) {
  const [e] = await prisma.$queryRaw<{ n: number; total: number }[]>`select count(*)::int as n, coalesce(sum(monthly_salary), 0)::float8 as total from payroll_employees where business_id = ${businessId} and is_active`;
  const runs = await prisma.$queryRaw<{ period: string; status: string; employees: number; total: number; paid: number; unpaid: number }[]>`select r.period, r.status, count(i.id)::int as employees, coalesce(sum(i.net), 0)::float8 as total, coalesce(sum(i.net) filter (where i.pay_status = 'paid'), 0)::float8 as paid, count(i.id) filter (where i.pay_status <> 'paid')::int as unpaid from payroll_runs r left join payroll_items i on i.run_id = r.id where r.business_id = ${businessId} and r.status <> 'cancelled' group by r.id order by r.period desc limit 3`;
  return { activeEmployees: e!.n, monthlyPayrollBeforeDeductions: e!.total, recentRuns: runs };
}
