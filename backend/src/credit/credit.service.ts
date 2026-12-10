import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { requirePublicId } from "../lib/public-id.js";
import { centsToString, decimalToCents } from "../lib/money.js";

type Ctx = { businessId: bigint };

const DAY = 86_400_000;
const BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "d90_plus"] as const;
type Bucket = (typeof BUCKETS)[number];

function bucketOf(daysOverdue: number): Bucket {
  if (daysOverdue <= 0) return "current";
  if (daysOverdue <= 30) return "d1_30";
  if (daysOverdue <= 60) return "d31_60";
  if (daysOverdue <= 90) return "d61_90";
  return "d90_plus";
}

/** Whole days past the due date (sale date + terms). Zero or less means not yet overdue. One rule for the ageing and the statement. */
function daysOverdueOf(saleDate: Date, termsDays: number, now: Date): number {
  return Math.floor((now.getTime() - (new Date(saleDate).getTime() + termsDays * DAY)) / DAY);
}

type OpenRow = {
  customer_public_id: string; customer_name: string; phone: string | null; terms: number; credit_limit: string;
  sale_public_id: string; receipt_number: string; sale_date: Date; total: string; balance_due: string;
};

/** Who owes what, how old it is, and what is overdue. Due date = sale date + the customer's terms. */
export async function ageing(ctx: Ctx, now = new Date()) {
  const rows = await prisma.$queryRaw<OpenRow[]>`
    select c.public_id::text as customer_public_id, c.name as customer_name, c.phone, c.credit_terms_days as terms, c.credit_limit::text as credit_limit,
           s.public_id::text as sale_public_id, s.receipt_number, s.sale_date, s.total::text, s.balance_due::text
      from sales s join customers c on c.id = s.customer_id
     where s.business_id = ${ctx.businessId} and s.status = 'completed' and s.balance_due > 0
     order by c.name asc, s.sale_date asc, s.id asc`;
  type Acc = { id: string; name: string; phone: string | null; terms: number; creditLimit: string; total: bigint; overdue: bigint; oldestDays: number; buckets: Record<Bucket, bigint>; invoices: number };
  const byCustomer = new Map<string, Acc>();
  const totals: Record<Bucket, bigint> = { current: 0n, d1_30: 0n, d31_60: 0n, d61_90: 0n, d90_plus: 0n };
  for (const r of rows) {
    const daysOverdue = daysOverdueOf(r.sale_date, r.terms, now);
    const b = bucketOf(daysOverdue);
    const cents = decimalToCents(r.balance_due);
    let a = byCustomer.get(r.customer_public_id);
    if (!a) {
      a = { id: r.customer_public_id, name: r.customer_name, phone: r.phone, terms: r.terms, creditLimit: r.credit_limit, total: 0n, overdue: 0n, oldestDays: 0, buckets: { current: 0n, d1_30: 0n, d31_60: 0n, d61_90: 0n, d90_plus: 0n }, invoices: 0 } as unknown as Acc;
      byCustomer.set(r.customer_public_id, a);
    }
    a.total += cents; a.buckets[b] += cents; a.invoices += 1;
    if (daysOverdue > 0) { a.overdue += cents; a.oldestDays = Math.max(a.oldestDays, daysOverdue); }
    totals[b] += cents;
  }
  const fmt = (m: Record<Bucket, bigint>) => Object.fromEntries(BUCKETS.map((k) => [k, centsToString(m[k])])) as Record<Bucket, string>;
  const customers = [...byCustomer.values()]
    .sort((x, y) => (x.overdue === y.overdue ? y.oldestDays - x.oldestDays || Number(y.total - x.total) : Number(y.overdue - x.overdue)))
    .map((a) => ({
      id: a.id, name: a.name, phone: a.phone, termsDays: a.terms, creditLimit: a.creditLimit,
      invoices: a.invoices, total: centsToString(a.total), overdue: centsToString(a.overdue), oldestOverdueDays: a.oldestDays, buckets: fmt(a.buckets),
    }));
  const grand = BUCKETS.reduce((s, k) => s + totals[k], 0n);
  return { asOf: now.toISOString(), totals: { ...fmt(totals), total: centsToString(grand), overdue: centsToString(grand - totals.current) }, customers };
}

async function customerOf(ctx: Ctx, idText: string) {
  const publicId = requirePublicId(idText, "Invalid customer id");
  const rows = await prisma.$queryRaw<{ id: bigint; public_id: string; name: string; phone: string | null; terms: number }[]>`
    select id, public_id::text as public_id, name, phone, credit_terms_days as terms from customers
     where public_id = ${publicId}::uuid and business_id = ${ctx.businessId}`;
  if (!rows[0]) throw new AppError(404, "Customer not found");
  return rows[0];
}

export async function setTerms(ctx: Ctx, idText: string, body: { termsDays?: unknown }) {
  const c = await customerOf(ctx, idText);
  const n = Number(body.termsDays);
  if (!Number.isInteger(n) || n < 0 || n > 365) throw new AppError(400, "Payment terms must be a whole number of days from 0 to 365");
  await prisma.$executeRaw`update customers set credit_terms_days = ${n}, updated_at = now() where id = ${c.id} and business_id = ${ctx.businessId}`;
  return { id: c.public_id, name: c.name, termsDays: n };
}

type Line = { date: Date; kind: "sale" | "payment"; reference: string; detail: string; debit: bigint; credit: bigint };

/** Customer account statement: every sale (debit) and payment (credit) with a running balance, plus what is overdue now. */
export async function statement(ctx: Ctx, idText: string, now = new Date()) {
  const c = await customerOf(ctx, idText);
  const sales = await prisma.$queryRaw<{ receipt_number: string; sale_date: Date; total: string; balance_due: string }[]>`
    select receipt_number, sale_date, total::text, balance_due::text from sales
     where business_id = ${ctx.businessId} and customer_id = ${c.id} and status = 'completed' order by sale_date asc, id asc`;
  const pays = await prisma.$queryRaw<{ payment_date: Date; amount: string; method: string; reference: string | null; receipt_number: string }[]>`
    select p.payment_date, p.amount::text, p.method, p.reference, s.receipt_number from payments p join sales s on s.id = p.sale_id
     where p.business_id = ${ctx.businessId} and s.customer_id = ${c.id} and s.status = 'completed' order by p.payment_date asc, p.id asc`;
  const lines: Line[] = [
    ...sales.map((s) => ({ date: s.sale_date, kind: "sale" as const, reference: s.receipt_number, detail: "Sale", debit: decimalToCents(s.total), credit: 0n })),
    ...pays.map((p) => ({ date: p.payment_date, kind: "payment" as const, reference: p.reference || p.receipt_number, detail: `Payment (${p.method})`, debit: 0n, credit: decimalToCents(p.amount) })),
  ].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime() || (a.kind === "sale" ? -1 : 1));
  let run = 0n;
  const out = lines.map((l) => { run += l.debit - l.credit; return { date: l.date, kind: l.kind, reference: l.reference, detail: l.detail, debit: centsToString(l.debit), credit: centsToString(l.credit), balance: centsToString(run) }; });
  const outstanding = sales.reduce((s, r) => s + decimalToCents(r.balance_due), 0n);
  let overdue = 0n;
  for (const s of sales) {
    const bal = decimalToCents(s.balance_due);
    if (bal <= 0n) continue;
    if (daysOverdueOf(s.sale_date, c.terms, now) > 0) overdue += bal;
  }
  return { customer: { id: c.public_id, name: c.name, phone: c.phone, termsDays: c.terms }, asOf: now.toISOString(), lines: out, outstanding: centsToString(outstanding), overdue: centsToString(overdue) };
}
