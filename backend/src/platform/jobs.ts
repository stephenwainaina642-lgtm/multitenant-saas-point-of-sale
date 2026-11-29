import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { effectiveStatus } from "../lib/subscription.js";
import { DEFAULT_TEMPLATES, REMINDER_KINDS, PLACEHOLDERS, dueReminder, renderTemplate, type ReminderKind } from "../lib/reminders.js";
import type { Mail } from "../lib/mailer.js";

/**
 * The platform's scheduled work, run by an outside trigger (a GitHub Actions schedule, or the "Run now" button) because
 * the free host sleeps and cannot keep a timer alive. Every step is safe to run twice:
 *  - only one run at a time (a "running" row blocks another for 10 minutes);
 *  - state changes are single guarded updates ("change X only if it is still Y");
 *  - a reminder is claimed by inserting its unique row (business + kind + renewal date + channel) BEFORE sending.
 * Nothing here deletes data or takes money. It records what it did in platform_job_runs, the subscription history and
 * the reminder log.
 */

type Sender = ((mail: Mail) => Promise<void>) | null;
export type JobDeps = { send: Sender; appUrl: string | null };
const DAY = 86_400_000;
const MAX_ATTEMPTS = 3;
const BATCH = 1000;

const kes = (n: number) => `KSh ${n.toLocaleString("en-KE", { maximumFractionDigits: 2 })}`;
const longDate = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Nairobi" });

/** Moves subscriptions whose dates ran out to grace, then expired, and writes it to their history. */
export async function applyTransitions(now = new Date()) {
  const out = { grace: 0, expired: 0 };
  const subs = await prisma.platformSubscription.findMany({
    where: { status: { in: ["trial", "active", "past_due", "grace", "cancelled"] }, currentPeriodEnd: { lt: now } },
    take: BATCH,
  });
  for (const s of subs) {
    const eff = effectiveStatus(s, now);
    if (!eff || (eff.status !== "grace" && eff.status !== "expired") || eff.status === s.status) continue;
    const moved = await prisma.platformSubscription.updateMany({ where: { id: s.id, status: s.status }, data: { status: eff.status, updatedAt: now } });
    if (moved.count === 0) continue; // someone (a payment, the platform owner) changed it meanwhile
    await prisma.$transaction([
      prisma.platformSubscriptionEvent.create({ data: { businessId: s.businessId, adminId: null, event: eff.status === "grace" ? "auto_grace" : "auto_expired", fromStatus: s.status, toStatus: eff.status, details: { reason: eff.status === "grace" ? "The paid period ended; the grace period started" : "The grace period ended; changes are now switched off", periodEnd: s.currentPeriodEnd, graceDays: s.graceDays } } }),
      prisma.platformAuditLog.create({ data: { adminId: null, action: `subscription.auto_${eff.status}`, businessId: s.businessId, reason: "Automatic, by date", details: { from: s.status, to: eff.status } } }),
    ]);
    out[eff.status]++;
  }
  return out;
}

async function templateFor(kind: ReminderKind) {
  const row = await prisma.platformMessageTemplate.findUnique({ where: { kind } });
  return row ? { subject: row.subject, body: row.body } : DEFAULT_TEMPLATES[kind];
}

/** Sends the one reminder that is due for each subscription, at most once per kind per renewal period. */
export async function sendReminders(deps: JobDeps, now = new Date()) {
  const out = { considered: 0, sent: 0, failed: 0, retried: 0, skippedNoEmail: 0 };
  const subs = await prisma.platformSubscription.findMany({
    where: {
      status: { in: ["trial", "active", "past_due", "grace"] }, currentPeriodEnd: { not: null }, agreedPrice: { gt: 0 },
      business: { isActive: true, approvalStatus: "approved", deletedAt: null },
    },
    include: { business: { select: { name: true, email: true, owner: { select: { name: true, email: true } } } } },
    take: BATCH,
  });
  for (const s of subs) {
    const kind = dueReminder({ currentPeriodEnd: s.currentPeriodEnd, graceDays: s.graceDays, status: s.status }, now);
    if (!kind || !s.currentPeriodEnd) continue;
    const to = s.business.owner?.email ?? s.business.email;
    if (!to) continue;
    out.considered++;
    if (!deps.send) { out.skippedNoEmail++; continue; } // e-mail is not set up: leave no trace, so it is sent once it is
    const key = { businessId: s.businessId, kind, periodEnd: s.currentPeriodEnd, channel: "email" };
    await prisma.platformReminder.createMany({ data: [{ ...key, businessName: s.business.name, recipient: to }], skipDuplicates: true });
    const row = await prisma.platformReminder.findUniqueOrThrow({ where: { businessId_kind_periodEnd_channel: key } });
    if (row.status === "sent" || row.attempts >= MAX_ATTEMPTS) continue;
    // A row that is still "pending" with attempts > 0 is being sent right now by another pass; only take it over if it has been stuck for 10 minutes.
    if (row.status === "pending" && row.attempts > 0 && row.updatedAt.getTime() > now.getTime() - 10 * 60_000) continue;
    if (row.attempts > 0) out.retried++;
    const claimed = await prisma.platformReminder.updateMany({ where: { id: row.id, status: row.status, attempts: row.attempts }, data: { attempts: { increment: 1 }, updatedAt: now } });
    if (claimed.count === 0) continue;
    const tpl = await templateFor(kind);
    const graceEnd = new Date(s.currentPeriodEnd.getTime() + s.graceDays * DAY);
    const vars: Record<string, string> = {
      customer: s.business.owner?.name ?? "there", business: s.business.name, package: s.planName, term: s.status === "trial" ? "free trial" : "subscription",
      date: longDate(s.currentPeriodEnd), amount: kes(Number(s.agreedPrice)), days: String(Math.max(0, Math.ceil((s.currentPeriodEnd.getTime() - now.getTime()) / DAY))),
      grace_end: longDate(graceEnd), link: deps.appUrl ?? "your nexaPOS sign-in page",
    };
    try {
      await deps.send({ to, subject: renderTemplate(tpl.subject, vars), text: renderTemplate(tpl.body, vars) });
      await prisma.platformReminder.update({ where: { id: row.id }, data: { status: "sent", sentAt: new Date(), error: null, updatedAt: new Date() } });
      out.sent++;
    } catch (e) {
      await prisma.platformReminder.update({ where: { id: row.id }, data: { status: "failed", error: (e instanceof Error ? e.message : "send failed").slice(0, 300), updatedAt: new Date() } });
      out.failed++;
    }
  }
  return out;
}

/** One full pass. Returns the run record. Safe to call as often as you like; overlapping calls are refused. */
export async function runJobs(trigger: "schedule" | "manual", deps: JobDeps, now = new Date()) {
  await prisma.platformJobRun.updateMany({ where: { status: "running", startedAt: { lt: new Date(Date.now() - 10 * 60_000) } }, data: { status: "failed", finishedAt: new Date(), error: "Interrupted (the server stopped mid-run)" } });
  const claimed = await prisma.$queryRaw<{ id: bigint }[]>`
    insert into platform_job_runs(trigger) select ${trigger} where not exists (select 1 from platform_job_runs where status = 'running' and started_at > now() - interval '10 minutes') on conflict do nothing returning id`;
  if (claimed.length === 0) throw new AppError(409, "A run is already in progress. Try again in a few minutes.");
  const id = claimed[0]!.id;
  const summary: Record<string, unknown> = {};
  const errors: string[] = [];
  const step = async (name: string, fn: () => Promise<unknown>) => { try { summary[name] = await fn(); } catch (e) { errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`); } };
  await step("transitions", () => applyTransitions(now));
  await step("reminders", () => sendReminders(deps, now));
  return prisma.platformJobRun.update({ where: { id }, data: { status: errors.length ? "failed" : "ok", finishedAt: new Date(), summary: summary as object, error: errors.join("; ") || null } });
}

// ---- Super Admin: view and edit ----

export async function automationOverview(deps: JobDeps) {
  const [runs, reminders, templates] = await Promise.all([
    prisma.platformJobRun.findMany({ orderBy: { startedAt: "desc" }, take: 15 }),
    prisma.platformReminder.findMany({ orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.platformMessageTemplate.findMany(),
  ]);
  const custom = new Map(templates.map((t) => [t.kind, t]));
  return {
    status: { emailReady: Boolean(deps.send), appUrl: deps.appUrl, tokenSet: Boolean(process.env.JOBS_TOKEN?.trim()) },
    runs: runs.map((r) => ({ id: r.id.toString(), trigger: r.trigger, status: r.status, startedAt: r.startedAt, finishedAt: r.finishedAt, summary: r.summary, error: r.error })),
    reminders: reminders.map((r) => ({ id: r.id.toString(), business: r.businessName, kind: r.kind, recipient: r.recipient, status: r.status, attempts: r.attempts, error: r.error, sentAt: r.sentAt, createdAt: r.createdAt })),
    templates: REMINDER_KINDS.map((k) => ({ kind: k, subject: (custom.get(k) ?? DEFAULT_TEMPLATES[k]).subject, body: (custom.get(k) ?? DEFAULT_TEMPLATES[k]).body, customised: custom.has(k) })),
    placeholders: PLACEHOLDERS,
  };
}

export async function saveTemplate(adminId: bigint, kind: string, body: Record<string, unknown>) {
  if (!(REMINDER_KINDS as readonly string[]).includes(kind)) throw new AppError(404, "Unknown message");
  if (body.reset === true) {
    await prisma.platformMessageTemplate.deleteMany({ where: { kind } });
    return { kind, ...DEFAULT_TEMPLATES[kind as ReminderKind], customised: false };
  }
  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const text = typeof body.body === "string" ? body.body.trim() : "";
  if (subject.length < 3 || subject.length > 200) throw new AppError(400, "The subject must be 3 to 200 characters");
  if (text.length < 10 || text.length > 4000) throw new AppError(400, "The message must be 10 to 4000 characters");
  const row = await prisma.platformMessageTemplate.upsert({ where: { kind }, create: { kind, subject, body: text, updatedBy: adminId }, update: { subject, body: text, updatedBy: adminId, updatedAt: new Date() } });
  await prisma.platformAuditLog.create({ data: { adminId, action: "template.update", reason: `Edited the "${kind}" message`, details: { kind } } });
  return { kind, subject: row.subject, body: row.body, customised: true };
}
