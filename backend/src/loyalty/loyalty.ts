import type { Tx } from "../sales/sale-calc.js";
import { AppError } from "../lib/errors.js";
import { decimalToCents } from "../lib/money.js";

/**
 * Customer loyalty points. Written as raw SQL on purpose, so it works with any generated client.
 * Rules: off until the owner turns it on; 1 point per `spendPerPoint` shillings actually PAID on a sale; each point is worth
 * `pointValue` shillings off when redeemed; points are earned only by a named customer; a voided sale takes back what it gave
 * and returns what it used. Every change is written to loyalty_events so a balance can always be explained.
 */

export type LoyaltySettings = { enabled: boolean; spendPerPointCents: bigint; pointValueCents: bigint };

export async function loyaltySettings(tx: Tx, businessId: bigint): Promise<LoyaltySettings> {
  const [b] = await tx.$queryRaw<{ enabled: boolean; spend: string; value: string }[]>`
    select (loyalty_enabled and 'loyalty' = any(modules)) as enabled, loyalty_spend_per_point::text as spend, loyalty_point_value::text as value from businesses where id = ${businessId}`;
  if (!b) throw new AppError(404, "Business not found");
  return { enabled: b.enabled, spendPerPointCents: decimalToCents(b.spend), pointValueCents: decimalToCents(b.value) };
}

/** The whole number of points a request asks to redeem (absent or 0 = none). */
export function parseRedeemPoints(value: unknown): number {
  if (value === undefined || value === null || value === "" || value === 0) return 0;
  const n = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 100_000_000) throw new AppError(400, "Points to use must be a whole number");
  return n;
}

async function record(tx: Tx, businessId: bigint, customerId: bigint, saleId: bigint | null, kind: string, points: number, balanceAfter: number, note: string | null, by: bigint | null) {
  await tx.$executeRaw`
    insert into loyalty_events (business_id, customer_id, sale_id, kind, points, balance_after, note, created_by)
    values (${businessId}, ${customerId}, ${saleId}, ${kind}, ${points}, ${balanceAfter}, ${note}, ${by})`;
}

/** Spend points on a sale. Refused (and the whole sale with it) if the customer does not have that many. */
export async function redeemPoints(tx: Tx, businessId: bigint, customerId: bigint, saleId: bigint, points: number, by: bigint) {
  const rows = await tx.$queryRaw<{ p: number }[]>`
    update customers set loyalty_points = loyalty_points - ${points}::int, updated_at = now()
     where id = ${customerId} and business_id = ${businessId} and loyalty_points >= ${points}::int returning loyalty_points as p`;
  if (rows.length === 0) throw new AppError(400, "This customer does not have that many points");
  await tx.$executeRaw`update sales set loyalty_redeemed = ${points}::int where id = ${saleId}`;
  await record(tx, businessId, customerId, saleId, "redeem", -points, rows[0]!.p, null, by);
  return rows[0]!.p;
}

/** Give points for the money actually paid on a sale. Returns the points earned and the new balance. */
export async function earnPoints(tx: Tx, businessId: bigint, customerId: bigint, saleId: bigint, paidCents: bigint, settings: LoyaltySettings, by: bigint) {
  const earned = Number(paidCents / settings.spendPerPointCents);
  if (earned <= 0) return { earned: 0, balance: await balanceOf(tx, businessId, customerId) };
  const [r] = await tx.$queryRaw<{ p: number }[]>`
    update customers set loyalty_points = loyalty_points + ${earned}::int, updated_at = now() where id = ${customerId} and business_id = ${businessId} returning loyalty_points as p`;
  await tx.$executeRaw`update sales set loyalty_earned = ${earned}::int where id = ${saleId}`;
  await record(tx, businessId, customerId, saleId, "earn", earned, r!.p, null, by);
  return { earned, balance: r!.p };
}

export async function balanceOf(tx: Tx, businessId: bigint, customerId: bigint): Promise<number> {
  const [r] = await tx.$queryRaw<{ p: number }[]>`select loyalty_points as p from customers where id = ${customerId} and business_id = ${businessId}`;
  return r?.p ?? 0;
}

/** A voided sale takes back the points it gave (never below zero) and returns the points it used. Runs inside the void's own transaction. */
export async function reverseForVoid(tx: Tx, businessId: bigint, saleId: bigint, by: bigint | null) {
  const [s] = await tx.$queryRaw<{ customer_id: bigint | null; earned: number; redeemed: number }[]>`
    select customer_id, loyalty_earned as earned, loyalty_redeemed as redeemed from sales where id = ${saleId} and business_id = ${businessId}`;
  if (!s || s.customer_id === null || (s.earned === 0 && s.redeemed === 0)) return;
  const [cur] = await tx.$queryRaw<{ p: number }[]>`select loyalty_points as p from customers where id = ${s.customer_id} and business_id = ${businessId} for update`;
  if (!cur) return;
  const taken = Math.min(s.earned, cur.p);
  let balance = cur.p - taken;
  if (taken > 0) await record(tx, businessId, s.customer_id, saleId, "reverse", -taken, balance, "Sale voided: points given are taken back", by);
  if (s.redeemed > 0) { balance += s.redeemed; await record(tx, businessId, s.customer_id, saleId, "reverse", s.redeemed, balance, "Sale voided: points used are returned", by); }
  await tx.$executeRaw`update customers set loyalty_points = ${balance}::int, updated_at = now() where id = ${s.customer_id}`;
}

/** Owner correction (a gift, a mistake). Cannot take a balance below zero. */
export async function adjustPoints(tx: Tx, businessId: bigint, customerId: bigint, points: number, note: string, by: bigint) {
  const rows = await tx.$queryRaw<{ p: number }[]>`
    update customers set loyalty_points = loyalty_points + ${points}::int, updated_at = now()
     where id = ${customerId} and business_id = ${businessId} and loyalty_points + ${points}::int >= 0 returning loyalty_points as p`;
  if (rows.length === 0) throw new AppError(400, "That would take the customer's points below zero");
  await record(tx, businessId, customerId, null, "adjust", points, rows[0]!.p, note, by);
  return rows[0]!.p;
}
