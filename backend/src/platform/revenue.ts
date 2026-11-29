import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { effectiveStatus } from "../lib/subscription.js";

/**
 * Revenue and customer numbers for the Super Admin, computed from the platform's own records only (subscriptions,
 * approved payments, subscription history). Nothing here is estimated from outside data.
 *
 *  - Collected = approved payments by the date they were paid. Refunded payments are listed separately, not counted.
 *  - MRR = what paying customers pay per month: monthly price, or annual price / 12. One-time licences, trials and
 *    complimentary plans are not recurring, so they are not in MRR. Only customers whose subscription is working right
 *    now (active, or in grace) count. ARR = MRR x 12.
 *  - Churned = businesses whose subscription was cancelled or expired by date in the period. The rate divides them by
 *    (paying customers now + churned), which is an approximation: the exact count at the start of the period is not kept.
 */
const DAY = 86_400_000;
const TZ_OFFSET = "+03:00"; // Africa/Nairobi has no daylight saving

export const monthlyEquivalent = (cycle: string, price: number) => (cycle === "monthly" ? price : cycle === "annual" ? price / 12 : 0);
const r2 = (n: number) => Math.round(n * 100) / 100;

function parseDay(v: unknown, label: string): Date | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new AppError(400, `${label} must be a date like 2026-11-30`);
  const d = new Date(`${v}T00:00:00${TZ_OFFSET}`);
  if (Number.isNaN(d.getTime())) throw new AppError(400, `${label} is not a real date`);
  return d;
}

export function rangeOf(q: { from?: unknown; to?: unknown }, now = new Date()) {
  const to = parseDay(q.to, "End date");
  const from = parseDay(q.from, "Start date");
  const end = to ? new Date(to.getTime() + DAY) : new Date(now.getTime() + 1000); // the end day is included
  const start = from ?? new Date(end.getTime() - 90 * DAY);
  if (start >= end) throw new AppError(400, "The start date must be before the end date");
  if (end.getTime() - start.getTime() > 5 * 366 * DAY) throw new AppError(400, "Choose a period of up to 5 years");
  return { start, end };
}

export async function revenueReport(q: { from?: unknown; to?: unknown }, now = new Date()) {
  const { start, end } = rangeOf(q, now);

  const subs = await prisma.platformSubscription.findMany({ where: { business: { deletedAt: null } }, include: { business: { select: { name: true, publicId: true } } }, take: 5000 });
  const byStatus: Record<string, number> = {};
  const planAgg = new Map<string, { plan: string; customers: number; mrr: number }>();
  let mrr = 0, paying = 0;
  const upcoming: { businessId: string; business: string; plan: string; status: string; renewsOn: Date | null; daysLeft: number | null; amount: number; billingCycle: string }[] = [];
  let trialsEndingSoon = 0;
  for (const s of subs) {
    const eff = effectiveStatus(s, now);
    if (!eff) continue;
    byStatus[eff.status] = (byStatus[eff.status] ?? 0) + 1;
    const price = Number(s.agreedPrice);
    const working = eff.status === "active" || eff.status === "grace";
    if (working && price > 0 && s.billingCycle !== "one_time") {
      const m = monthlyEquivalent(s.billingCycle, price);
      mrr += m; paying++;
      const a = planAgg.get(s.planName) ?? { plan: s.planName, customers: 0, mrr: 0 };
      a.customers++; a.mrr += m; planAgg.set(s.planName, a);
    }
    const renewing = (eff.status === "trial" || eff.status === "active" || eff.status === "grace") && eff.periodEnd && eff.periodEnd.getTime() <= now.getTime() + 30 * DAY && s.billingCycle !== "one_time";
    if (renewing) upcoming.push({ businessId: s.business.publicId, business: s.business.name, plan: s.planName, status: eff.status, renewsOn: eff.periodEnd, daysLeft: eff.daysLeft, amount: price, billingCycle: s.billingCycle });
    if (eff.status === "trial" && eff.periodEnd && eff.periodEnd.getTime() <= now.getTime() + 7 * DAY) trialsEndingSoon++;
  }
  upcoming.sort((a, b) => (a.renewsOn?.getTime() ?? 0) - (b.renewsOn?.getTime() ?? 0));

  const [approved, refunded, pending, churnRows, newCustomers] = await Promise.all([
    prisma.platformPayment.findMany({ where: { status: "approved", paidAt: { gte: start, lt: end } }, select: { amount: true, method: true, planName: true } }),
    prisma.platformPayment.aggregate({ where: { status: "refunded", paidAt: { gte: start, lt: end } }, _sum: { amount: true }, _count: true }),
    prisma.platformPayment.aggregate({ where: { status: "pending" }, _sum: { amount: true }, _count: true }),
    prisma.platformSubscriptionEvent.findMany({ where: { event: { in: ["cancel", "auto_expired"] }, createdAt: { gte: start, lt: end } }, select: { businessId: true }, distinct: ["businessId"] }),
    prisma.platformSubscription.count({ where: { createdAt: { gte: start, lt: end }, business: { deletedAt: null } } }),
  ]);
  const by = (key: (p: (typeof approved)[number]) => string) => {
    const m = new Map<string, { name: string; amount: number; count: number }>();
    for (const p of approved) { const k = key(p); const a = m.get(k) ?? { name: k, amount: 0, count: 0 }; a.amount += Number(p.amount); a.count++; m.set(k, a); }
    return [...m.values()].map((x) => ({ ...x, amount: r2(x.amount) })).sort((a, b) => b.amount - a.amount);
  };
  const collected = r2(approved.reduce((t, p) => t + Number(p.amount), 0));

  // The last 12 calendar months, in Nairobi time, independent of the chosen period.
  const monthly = await prisma.$queryRaw<{ m: string; total: number; n: number }[]>`
    select to_char(date_trunc('month', paid_at at time zone 'Africa/Nairobi'), 'YYYY-MM') as m, sum(amount)::float8 as total, count(*)::int as n
    from platform_payments where status = 'approved' and paid_at >= date_trunc('month', (now() at time zone 'Africa/Nairobi') - interval '11 months') at time zone 'Africa/Nairobi'
    group by 1 order by 1`;

  const churned = churnRows.length;
  return {
    period: { from: start, to: end },
    summary: {
      mrr: r2(mrr), arr: r2(mrr * 12), payingCustomers: paying, collected, paymentsCount: approved.length,
      refunded: r2(Number(refunded._sum.amount ?? 0)), refundedCount: refunded._count,
      pending: r2(Number(pending._sum.amount ?? 0)), pendingCount: pending._count,
      newCustomers, churned, churnRate: paying + churned > 0 ? r2((churned / (paying + churned)) * 100) : null, trialsEndingSoon,
    },
    byStatus,
    byPlan: [...planAgg.values()].map((p) => ({ ...p, mrr: r2(p.mrr) })).sort((a, b) => b.mrr - a.mrr),
    byMethod: by((p) => p.method),
    byPlanCollected: by((p) => p.planName ?? "No plan"),
    monthly,
    upcoming: upcoming.slice(0, 100),
  };
}

/** Rows for the CSV download: approved and refunded payments in the period. */
export async function paymentsForExport(q: { from?: unknown; to?: unknown }, now = new Date()) {
  const { start, end } = rangeOf(q, now);
  const rows = await prisma.platformPayment.findMany({ where: { status: { in: ["approved", "refunded"] }, paidAt: { gte: start, lt: end } }, orderBy: { paidAt: "asc" }, take: 5000 });
  return rows.map((p) => ({ receiptNo: p.receiptNo, paidAt: p.paidAt, business: p.businessName, plan: p.planName, method: p.method, reference: p.reference, amount: Number(p.amount), currency: p.currency, status: p.status, periodFrom: p.periodFrom, periodTo: p.periodTo }));
}
