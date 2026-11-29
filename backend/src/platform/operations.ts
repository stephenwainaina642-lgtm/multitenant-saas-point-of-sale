import type { Prisma } from "../generated/prisma/client.js";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { requirePublicId } from "../lib/public-id.js";
import type { Mail } from "../lib/mailer.js";

/**
 * Operations for the Super Admin: support tickets (opened by business owners, answered here), installation / training
 * work, and a read-only health view of each business's payment integrations. Nothing here reads or shows any secret.
 */

export const TICKET_STATUSES = ["open", "in_progress", "waiting_customer", "resolved", "closed"] as const;
const CATEGORIES = ["billing", "technical", "training", "other"] as const;
const PRIORITIES = ["low", "normal", "high"] as const;
const JOB_KINDS = ["installation", "training", "data_import", "other"] as const;
const JOB_STATUSES = ["requested", "scheduled", "done", "cancelled"] as const;
const HOUR = 3_600_000;

const oneOf = <T extends string>(list: readonly T[], v: unknown, label: string): T => {
  if (typeof v !== "string" || !(list as readonly string[]).includes(v)) throw new AppError(400, `${label} must be one of: ${list.join(", ")}`);
  return v as T;
};
function textOf(v: unknown, label: string, min: number, max: number) {
  const t = typeof v === "string" ? v.trim() : "";
  if (t.length < min) throw new AppError(400, min <= 1 ? `${label} is required` : `${label} must be at least ${min} characters`);
  if (t.length > max) throw new AppError(400, `${label} must be at most ${max} characters`);
  return t;
}
const optText = (v: unknown, label: string, max: number) => (v === undefined || v === null || String(v).trim() === "" ? null : textOf(v, label, 1, max));

// ---------------------------------------------------------------- what the business owner sees

type TicketRow = NonNullable<Awaited<ReturnType<typeof prisma.platformTicket.findFirst>>>;
const formatTicket = (t: TicketRow, extra: Record<string, unknown> = {}) => ({
  id: t.publicId, subject: t.subject, category: t.category, priority: t.priority, status: t.status, customerUnread: t.customerUnread,
  createdAt: t.createdAt, lastMessageAt: t.lastMessageAt, closedAt: t.closedAt, ...extra,
});
const formatMessage = (m: { authorType: string; authorName: string; body: string; createdAt: Date }) => ({ from: m.authorType, name: m.authorName, body: m.body, at: m.createdAt });

export async function listOwnTickets(businessId: bigint) {
  const rows = await prisma.platformTicket.findMany({ where: { businessId }, orderBy: { lastMessageAt: "desc" }, take: 100 });
  return rows.map((t) => formatTicket(t));
}

async function ownTicket(businessId: bigint, idText: string) {
  const publicId = requirePublicId(idText, "A valid ticket ID is required");
  const t = await prisma.platformTicket.findFirst({ where: { publicId, businessId } }); // a ticket of another business looks like a missing one
  if (!t) throw new AppError(404, "Ticket not found");
  return t;
}

export async function createOwnTicket(businessId: bigint, userId: bigint, userName: string, body: Record<string, unknown>) {
  const subject = textOf(body.subject, "Subject", 3, 200);
  const message = textOf(body.message, "Message", 1, 4000);
  const category = body.category === undefined ? "other" : oneOf(CATEGORIES, body.category, "Category");
  if ((await prisma.platformTicket.count({ where: { businessId, createdAt: { gt: new Date(Date.now() - HOUR) } } })) >= 10) throw new AppError(429, "Too many requests in the last hour. Please wait, or add to an existing request.");
  const t = await prisma.platformTicket.create({ data: { businessId, createdByUserId: userId, subject, category, messages: { create: { authorType: "customer", authorName: userName.slice(0, 120), body: message } } } });
  return formatTicket(t);
}

export async function getOwnTicket(businessId: bigint, idText: string) {
  let t = await ownTicket(businessId, idText);
  if (t.customerUnread) t = await prisma.platformTicket.update({ where: { id: t.id }, data: { customerUnread: false } });
  const messages = await prisma.platformTicketMessage.findMany({ where: { ticketId: t.id }, orderBy: { createdAt: "asc" } });
  return formatTicket(t, { messages: messages.map(formatMessage) });
}

export async function replyOwnTicket(businessId: bigint, userName: string, idText: string, body: Record<string, unknown>) {
  const t = await ownTicket(businessId, idText);
  const message = textOf(body.message, "Message", 1, 4000);
  const recent = await prisma.platformTicketMessage.count({ where: { authorType: "customer", createdAt: { gt: new Date(Date.now() - HOUR) }, ticket: { businessId } } });
  if (recent >= 30) throw new AppError(429, "Too many messages in the last hour. Please wait a little.");
  const now = new Date();
  await prisma.$transaction([
    prisma.platformTicketMessage.create({ data: { ticketId: t.id, authorType: "customer", authorName: userName.slice(0, 120), body: message } }),
    // an answer from the customer brings a finished or waiting request back to the team
    prisma.platformTicket.update({ where: { id: t.id }, data: { status: "open", closedAt: null, lastMessageAt: now, updatedAt: now } }),
  ]);
  return getOwnTicket(businessId, idText);
}

export async function closeOwnTicket(businessId: bigint, idText: string) {
  const t = await ownTicket(businessId, idText);
  const now = new Date();
  await prisma.platformTicket.update({ where: { id: t.id }, data: { status: "closed", closedAt: now, updatedAt: now } });
  return getOwnTicket(businessId, idText);
}

export const unreadTicketCount = (businessId: bigint) => prisma.platformTicket.count({ where: { businessId, customerUnread: true } });

// ---------------------------------------------------------------- Super Admin: tickets

export async function listTickets(q: { status?: string }) {
  const where: Prisma.PlatformTicketWhereInput = q.status && (TICKET_STATUSES as readonly string[]).includes(q.status) ? { status: q.status } : q.status === "active" ? { status: { in: ["open", "in_progress", "waiting_customer"] } } : {};
  const [rows, groups] = await Promise.all([
    prisma.platformTicket.findMany({ where, orderBy: { lastMessageAt: "desc" }, take: 200, include: { business: { select: { name: true, publicId: true } } } }),
    prisma.platformTicket.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  return {
    counts: Object.fromEntries(groups.map((g) => [g.status, g._count._all])),
    tickets: rows.map((t) => formatTicket(t, { business: t.business.name, businessId: t.business.publicId })),
  };
}

async function ticketByPublicId(idText: string) {
  const publicId = requirePublicId(idText, "A valid ticket ID is required");
  const t = await prisma.platformTicket.findUnique({ where: { publicId }, include: { business: { select: { name: true, publicId: true, email: true, owner: { select: { name: true, email: true } } } } } });
  if (!t) throw new AppError(404, "Ticket not found");
  return t;
}

export async function getTicket(idText: string) {
  const t = await ticketByPublicId(idText);
  const messages = await prisma.platformTicketMessage.findMany({ where: { ticketId: t.id }, orderBy: { createdAt: "asc" } });
  return formatTicket(t, { business: t.business.name, businessId: t.business.publicId, messages: messages.map(formatMessage) });
}

export async function replyTicket(adminId: bigint, adminName: string, idText: string, body: Record<string, unknown>, send: ((m: Mail) => Promise<void>) | null) {
  const t = await ticketByPublicId(idText);
  const message = textOf(body.message, "Message", 1, 4000);
  const status = body.status === undefined ? "waiting_customer" : oneOf(TICKET_STATUSES, body.status, "Status");
  const now = new Date();
  const closing = status === "resolved" || status === "closed";
  await prisma.$transaction([
    prisma.platformTicketMessage.create({ data: { ticketId: t.id, authorType: "platform", authorName: adminName.slice(0, 120), body: message } }),
    prisma.platformTicket.update({ where: { id: t.id }, data: { status, customerUnread: true, lastMessageAt: now, updatedAt: now, closedAt: closing ? now : null } }),
    prisma.platformAuditLog.create({ data: { adminId, action: "ticket.reply", businessId: t.businessId, reason: `Replied to "${t.subject}"`, details: { ticket: t.publicId, status } } }),
  ]);
  // Best effort: tell the owner by e-mail. If e-mail is not set up or fails, the reply is still waiting in their app.
  const to = t.business.owner?.email ?? t.business.email;
  let emailed = false;
  if (send && to) {
    try { await send({ to, subject: `Reply to your request: ${t.subject}`, text: `Hello ${t.business.owner?.name ?? "there"},\n\nWe replied to your request "${t.subject}":\n\n${message}\n\nYou can answer from Settings > Help in your nexaPOS account.\n\nnexaPOS support` }); emailed = true; } catch { /* keep going */ }
  }
  return { ...(await getTicket(idText)), emailed };
}

export async function updateTicket(adminId: bigint, idText: string, body: Record<string, unknown>) {
  const t = await ticketByPublicId(idText);
  const data: Prisma.PlatformTicketUncheckedUpdateInput = { updatedAt: new Date() };
  if (body.status !== undefined) { const s = oneOf(TICKET_STATUSES, body.status, "Status"); data.status = s; data.closedAt = s === "resolved" || s === "closed" ? new Date() : null; }
  if (body.priority !== undefined) data.priority = oneOf(PRIORITIES, body.priority, "Priority");
  if (Object.keys(data).length === 1) throw new AppError(400, "Nothing to change");
  await prisma.$transaction([
    prisma.platformTicket.update({ where: { id: t.id }, data }),
    prisma.platformAuditLog.create({ data: { adminId, action: "ticket.update", businessId: t.businessId, reason: `Changed request "${t.subject}"`, details: { ticket: t.publicId, status: body.status ?? null, priority: body.priority ?? null } } }),
  ]);
  return getTicket(idText);
}

// ---------------------------------------------------------------- Super Admin: installation, training and other jobs

type JobRow = NonNullable<Awaited<ReturnType<typeof prisma.platformServiceJob.findFirst>>>;
const formatJob = (j: JobRow, businessPublicId: string | null = null) => ({ id: j.publicId, businessName: j.businessName, businessId: businessPublicId, kind: j.kind, status: j.status, scheduledFor: j.scheduledFor, completedAt: j.completedAt, fee: Number(j.fee), assignedTo: j.assignedTo, notes: j.notes, createdAt: j.createdAt });

export async function listJobs(q: { status?: string }) {
  const where: Prisma.PlatformServiceJobWhereInput = q.status === "open" ? { status: { in: ["requested", "scheduled"] } } : q.status && (JOB_STATUSES as readonly string[]).includes(q.status) ? { status: q.status } : {};
  const rows = await prisma.platformServiceJob.findMany({ where, orderBy: [{ scheduledFor: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }], take: 300 });
  const ids = [...new Set(rows.map((r) => r.businessId).filter((x): x is bigint => x !== null))];
  const biz = ids.length ? await prisma.business.findMany({ where: { id: { in: ids } }, select: { id: true, publicId: true } }) : [];
  const pub = new Map(biz.map((b) => [String(b.id), b.publicId]));
  return rows.map((r) => formatJob(r, r.businessId ? pub.get(String(r.businessId)) ?? null : null));
}

function moneyOf(v: unknown) {
  if (v === undefined || v === null || v === "") return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100_000_000) throw new AppError(400, "The fee must be a number from 0 up");
  return Math.round(n * 100) / 100;
}
function dateOf(v: unknown, label: string) {
  if (v === undefined || v === null || v === "") return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new AppError(400, `${label} is not a valid date`);
  return d;
}

export async function createJob(adminId: bigint, body: Record<string, unknown>) {
  let businessId: bigint | null = null;
  let businessName = optText(body.businessName, "Business name", 255);
  if (body.businessId) {
    const b = await prisma.business.findUnique({ where: { publicId: requirePublicId(body.businessId, "A valid business ID is required") }, select: { id: true, name: true } });
    if (!b) throw new AppError(404, "Business not found");
    businessId = b.id; businessName = b.name;
  }
  if (!businessName) throw new AppError(400, "Choose a business or type the customer's name");
  const kind = oneOf(JOB_KINDS, body.kind, "Kind");
  const scheduledFor = dateOf(body.scheduledFor, "The scheduled date");
  const job = await prisma.$transaction(async (tx) => {
    const j = await tx.platformServiceJob.create({ data: { businessId, businessName, kind, status: scheduledFor ? "scheduled" : "requested", scheduledFor, fee: moneyOf(body.fee), assignedTo: optText(body.assignedTo, "Assigned to", 120), notes: optText(body.notes, "Notes", 2000), createdBy: adminId } });
    await tx.platformAuditLog.create({ data: { adminId, action: "service_job.create", businessId, reason: `Added ${kind} for ${businessName}`, details: { job: j.publicId, kind } } });
    return j;
  });
  return formatJob(job, businessId ? String(body.businessId) : null);
}

export async function updateJob(adminId: bigint, idText: string, body: Record<string, unknown>) {
  const job = await prisma.platformServiceJob.findUnique({ where: { publicId: requirePublicId(idText, "A valid job ID is required") } });
  if (!job) throw new AppError(404, "Job not found");
  const data: Prisma.PlatformServiceJobUncheckedUpdateInput = { updatedAt: new Date() };
  if (body.fee !== undefined) data.fee = moneyOf(body.fee);
  if (body.assignedTo !== undefined) data.assignedTo = optText(body.assignedTo, "Assigned to", 120);
  if (body.notes !== undefined) data.notes = optText(body.notes, "Notes", 2000);
  if (body.scheduledFor !== undefined) data.scheduledFor = dateOf(body.scheduledFor, "The scheduled date");
  if (body.status !== undefined) {
    const s = oneOf(JOB_STATUSES, body.status, "Status");
    if ((job.status === "done" || job.status === "cancelled") && s !== job.status) throw new AppError(409, `This job is already ${job.status}. Add a new job instead.`);
    data.status = s;
    if (s === "done") data.completedAt = dateOf(body.completedAt, "The completion date") ?? new Date();
    if (s === "scheduled" && !(data.scheduledFor ?? job.scheduledFor)) throw new AppError(400, "Pick the date it is scheduled for");
  }
  if (Object.keys(data).length === 1) throw new AppError(400, "Nothing to change");
  const updated = await prisma.$transaction(async (tx) => {
    const j = await tx.platformServiceJob.update({ where: { id: job.id }, data });
    await tx.platformAuditLog.create({ data: { adminId, action: "service_job.update", businessId: job.businessId, reason: `Updated ${job.kind} for ${job.businessName}`, details: { job: job.publicId, from: job.status, to: j.status } } });
    return j;
  });
  const pub = updated.businessId ? (await prisma.business.findUnique({ where: { id: updated.businessId }, select: { publicId: true } }))?.publicId ?? null : null;
  return formatJob(updated, pub);
}

// ---------------------------------------------------------------- Super Admin: integration health (read-only, no secrets)

export async function integrationHealth() {
  const conns = await prisma.integrationConnection.findMany({
    where: { business: { deletedAt: null } }, orderBy: { updatedAt: "desc" }, take: 500,
    select: { id: true, provider: true, environment: true, isEnabled: true, lastTestStatus: true, lastTestAt: true, lastTestMessage: true, lastTestVersion: true, settingsVersion: true, business: { select: { name: true, publicId: true } } },
  });
  const since = new Date(Date.now() - 7 * 24 * HOUR);
  const [mp, pp] = await Promise.all([
    prisma.mpesaPaymentRequest.groupBy({ by: ["connectionId", "status"], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.pesapalPaymentRequest.groupBy({ by: ["connectionId", "status"], where: { createdAt: { gte: since } }, _count: { _all: true } }),
  ]);
  const tally = new Map<string, { paid: number; problems: number; waiting: number }>();
  for (const g of [...mp, ...pp]) {
    const k = String(g.connectionId); const a = tally.get(k) ?? { paid: 0, problems: 0, waiting: 0 };
    if (g.status === "paid") a.paid += g._count._all; else if (["failed", "unconfirmed", "expired"].includes(g.status)) a.problems += g._count._all; else if (g.status === "pending") a.waiting += g._count._all;
    tally.set(k, a);
  }
  return conns.map((c) => {
    const t = tally.get(String(c.id)) ?? { paid: 0, problems: 0, waiting: 0 };
    const tested = c.lastTestStatus === null ? "never" : c.lastTestVersion !== c.settingsVersion ? "outdated" : c.lastTestStatus; // a test only counts for the settings it ran against
    const attention = c.isEnabled && (tested !== "ok" || t.problems > 0);
    return { business: c.business.name, businessId: c.business.publicId, provider: c.provider, environment: c.environment, enabled: c.isEnabled, test: tested, testedAt: c.lastTestAt, testMessage: c.lastTestMessage, last7Days: t, attention };
  }).sort((a, b) => Number(b.attention) - Number(a.attention));
}
