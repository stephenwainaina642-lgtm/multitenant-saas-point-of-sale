import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { checkedPaymentReference, isMpesaClash, MPESA_CLASH_MESSAGE } from "../lib/mpesa.js";
import { requirePublicId } from "../lib/public-id.js";
import { centsToString, decimalToCents, parseMoney } from "../lib/money.js";

/**
 * Lay-by: stock is taken when the lay-by starts (so nobody else can sell it); the customer pays in parts; the goods are
 * handed over ("collected") only when the balance is zero. Cancelling is an ordinary void of the sale, which puts the stock
 * back and refunds what was paid (see sale-adjustments.service.ts).
 */
type Actor = { userId: string; onlyOwnSales: boolean };

type Row = {
  id: bigint; public_id: string; receipt_number: string; sale_date: Date; total: string; amount_paid: string; balance_due: string;
  layby_status: string; layby_due_date: Date | null; layby_collected_at: Date | null; customer_id: bigint | null; customer_name: string | null; customer_phone: string | null;
  items: string | null; overdue: boolean;
};

const shape = (r: Row) => ({
  id: r.public_id,
  receiptNumber: r.receipt_number,
  startedAt: r.sale_date,
  status: r.layby_status,
  total: r.total, amountPaid: r.amount_paid, balanceDue: r.balance_due,
  dueDate: r.layby_due_date ? r.layby_due_date.toISOString().slice(0, 10) : null,
  overdue: r.overdue,
  collectedAt: r.layby_collected_at,
  customer: r.customer_id ? { name: r.customer_name, phone: r.customer_phone } : null,
  items: r.items ?? "",
});

const SELECT = `
  select s.id, s.public_id::text as public_id, s.receipt_number, s.sale_date, s.total::text, s.amount_paid::text, s.balance_due::text,
         s.layby_status, s.layby_due_date, s.layby_collected_at, s.customer_id, c.name as customer_name, c.phone as customer_phone,
         (select string_agg(p.name || ' x' || trim(trailing '.' from trim(trailing '0' from i.quantity::text)), ', ' order by i.id)
            from sale_items i join products p on p.id = i.product_id where i.sale_id = s.id) as items,
         (s.layby_status = 'open' and s.layby_due_date is not null and s.layby_due_date < (now() at time zone 'Africa/Nairobi')::date) as overdue
    from sales s left join customers c on c.id = s.customer_id`;

export async function listLaybys(businessId: bigint, status: string, actor: Actor) {
  const st = ["open", "collected", "cancelled"].includes(status) ? status : "open";
  const own = actor.onlyOwnSales ? BigInt(actor.userId) : null;
  const rows = await prisma.$queryRawUnsafe<Row[]>(
    `${SELECT} where s.business_id = $1 and s.layby_status = $2 and ($3::bigint is null or s.salesperson_id = $3::bigint)
      order by s.sale_date desc, s.id desc limit 200`, businessId, st, own);
  return rows.map(shape);
}

async function lock(tx: Pick<typeof prisma, "$queryRawUnsafe">, businessId: bigint, publicIdText: string, actor: Actor) {
  const publicId = requirePublicId(publicIdText, "Invalid lay-by id");
  const own = actor.onlyOwnSales ? BigInt(actor.userId) : null;
  const [r] = await tx.$queryRawUnsafe<Row[]>(
    `${SELECT} where s.business_id = $1 and s.public_id = $2::uuid and s.layby_status is not null and ($3::bigint is null or s.salesperson_id = $3::bigint) for update of s`,
    businessId, publicId, own);
  if (!r) throw new AppError(404, "Lay-by not found");
  return r;
}

export async function getLayby(businessId: bigint, publicIdText: string, actor: Actor) {
  const r = await lock(prisma, businessId, publicIdText, actor).catch((e) => { throw e; });
  const payments = await prisma.$queryRaw<{ amount: string; method: string; reference: string | null; created_at: Date }[]>`
    select amount::text, method, reference, created_at from payments where sale_id = ${r.id} order by id`;
  return { ...shape(r), payments: payments.map((p) => ({ amount: p.amount, method: p.method, reference: p.reference, at: p.created_at })) };
}

export async function payLayby(businessId: bigint, publicIdText: string, actor: Actor, body: { amount?: unknown; method?: unknown; reference?: unknown }) {
  const amount = parseMoney(body.amount, "Payment amount");
  if (amount <= 0n) throw new AppError(400, "Payment amount must be greater than zero");
  const method = typeof body.method === "string" ? body.method.trim().toLowerCase() : "";
  if (!method) throw new AppError(400, "Payment method is required");
  try {
    return await prisma.$transaction(async (tx) => {
      const r = await lock(tx, businessId, publicIdText, actor);
      if (r.layby_status !== "open") throw new AppError(409, `This lay-by is already ${r.layby_status}`);
      const due = decimalToCents(r.balance_due);
      if (amount > due) throw new AppError(400, `Payment cannot exceed the balance (${centsToString(due)})`);
      const reference = await checkedPaymentReference(tx, businessId, method, body.reference);
      const newPaid = decimalToCents(r.amount_paid) + amount;
      const newDue = decimalToCents(r.total) - newPaid;
      await tx.payment.create({
        data: { businessId, saleId: r.id, amount: centsToString(amount), method, reference, notes: "Lay-by payment", createdBy: BigInt(actor.userId) },
      });
      await tx.sale.update({
        where: { id: r.id },
        data: { amountPaid: centsToString(newPaid), balanceDue: centsToString(newDue), paymentStatus: newDue === 0n ? "paid" : "partial" },
      });
      if (r.customer_id) {
        await tx.$executeRaw`update customers set balance = greatest(balance - ${centsToString(amount)}::numeric, 0), updated_at = now() where id = ${r.customer_id} and business_id = ${businessId}`;
      }
      await tx.auditLog.create({ data: { businessId, userId: BigInt(actor.userId), action: "layby.payment", entity: "sale", entityId: r.id, details: { amount: centsToString(amount), method, receipt: r.receipt_number } } });
      return { receiptNumber: r.receipt_number, paid: centsToString(amount), amountPaid: centsToString(newPaid), balanceDue: centsToString(newDue), readyToCollect: newDue === 0n };
    });
  } catch (e) {
    if (isMpesaClash(e)) throw new AppError(409, MPESA_CLASH_MESSAGE);
    throw e;
  }
}

/** Hand over the goods. Only when nothing is left to pay. */
export async function collectLayby(businessId: bigint, publicIdText: string, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const r = await lock(tx, businessId, publicIdText, actor);
    if (r.layby_status !== "open") throw new AppError(409, `This lay-by is already ${r.layby_status}`);
    if (decimalToCents(r.balance_due) > 0n) throw new AppError(409, `The customer still owes ${r.balance_due}. Collect only when it is fully paid.`);
    await tx.$executeRaw`update sales set layby_status = 'collected', layby_collected_at = now() where id = ${r.id}`;
    await tx.auditLog.create({ data: { businessId, userId: BigInt(actor.userId), action: "layby.collect", entity: "sale", entityId: r.id, details: { receipt: r.receipt_number } } });
    return { receiptNumber: r.receipt_number, status: "collected" };
  });
}
