import crypto from "node:crypto";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { PesapalAuthError, PesapalNetworkError, getTransactionStatus, registerIpn, submitOrder, type PesapalCreds } from "../modules/integrations/providers/pesapal/client.js";
import { callbackBase } from "../modules/integrations/mpesa-payments.service.js";
import { approvePayment } from "./billing.js";

/**
 * nexaPOS's OWN Pesapal account, used to collect subscription payments (card, M-Pesa and bank through Pesapal's page).
 * Separate from the Pesapal each business connects to take money from its own customers. The keys live only in the
 * server's environment variables, never in the database, the browser or a response.
 *
 * Same safety rules as the M-Pesa version:
 *  - The server decides the price; the browser only says how many periods.
 *  - Neither the customer's return to our page nor Pesapal's notification (IPN) pays anything. Only Pesapal's own
 *    status answer ("completed", for this order, in KES, for the amount we asked) approves the payment.
 *  - Approval goes through approvePayment, which claims the payment in one statement, so repeats can't credit twice.
 *  - Anything unclear stays PENDING for the platform owner to decide by hand.
 */

export type PlatformPesapalConfig = { creds: PesapalCreds };

export function platformPesapalConfig(env: NodeJS.ProcessEnv = process.env): PlatformPesapalConfig | null {
  const key = env.PLATFORM_PESAPAL_CONSUMER_KEY?.trim();
  const secret = env.PLATFORM_PESAPAL_CONSUMER_SECRET?.trim();
  if (!key || !secret) return null;
  const environment = env.PLATFORM_PESAPAL_ENV?.trim() === "production" ? "production" : "sandbox";
  return { creds: { environment, consumerKey: key, consumerSecret: secret, cacheId: crypto.createHash("sha256").update(`pp:${key}:${secret}:${environment}`).digest("hex") } };
}

/** What the Super Admin may see: never a key or secret. */
export function platformPesapalStatus() {
  const c = platformPesapalConfig();
  let callbackReady = true;
  try { callbackBase(); } catch { callbackReady = false; }
  return { configured: Boolean(c), environment: c?.creds.environment ?? null, callbackReady, missing: ["PLATFORM_PESAPAL_CONSUMER_KEY", "PLATFORM_PESAPAL_CONSUMER_SECRET"].filter((k) => !process.env[k]?.trim()) };
}

const GIVE_UP_MINUTES = 90; // a hosted page can sit open a while; after this with no answer a person decides
/** Raw SQL (not the generated client) so this works without regenerating Prisma; schema.prisma documents the table. */
type Req = { id: bigint; publicId: string; businessId: bigint; paymentId: bigint; userId: bigint | null; amount: number; status: string; merchantReference: string; orderTrackingId: string | null; redirectUrl: string | null; confirmationCode: string | null; paidAmount: number | null; payMethod: string | null; resultDesc: string | null; lastCheckedAt: Date | null; createdAt: Date };
const COLS = `id, public_id::text as "publicId", business_id as "businessId", payment_id as "paymentId", user_id as "userId", amount::float as amount, status, merchant_reference as "merchantReference", order_tracking_id as "orderTrackingId", redirect_url as "redirectUrl", confirmation_code as "confirmationCode", paid_amount::float as "paidAmount", pay_method as "payMethod", result_desc as "resultDesc", last_checked_at as "lastCheckedAt", created_at as "createdAt"`;
const byId = async (id: bigint) => (await prisma.$queryRawUnsafe<Req[]>(`select ${COLS} from platform_pesapal_requests where id = $1`, id))[0]!;
/** Moves a request to a new state only if it is still in one of the allowed states; returns how many rows changed. */
async function move(id: bigint, from: string[], set: { status?: string; resultDesc?: string | null; confirmationCode?: string | null; paidAmount?: number | null; payMethod?: string | null; orderTrackingId?: string; redirectUrl?: string }) {
  const cols: string[] = []; const vals: unknown[] = [id, from];
  for (const [k, v] of Object.entries(set)) { vals.push(v); cols.push(`${({ status: "status", resultDesc: "result_desc", confirmationCode: "confirmation_code", paidAmount: "paid_amount", payMethod: "pay_method", orderTrackingId: "order_tracking_id", redirectUrl: "redirect_url" } as Record<string, string>)[k]} = $${vals.length}`); }
  return Number(await prisma.$executeRawUnsafe(`update platform_pesapal_requests set ${cols.join(", ")}, updated_at = now() where id = $1 and status = any($2::text[])`, ...vals));
}
const present = (r: Req) => ({ id: r.publicId, status: r.status, amount: Number(r.amount), message: r.resultDesc, receipt: r.confirmationCode, redirectUrl: r.status === "sent" ? r.redirectUrl : null, createdAt: r.createdAt });

async function trail(r: Req, name: string, detail: Record<string, unknown>) {
  await prisma.$transaction([
    prisma.platformSubscriptionEvent.create({ data: { businessId: r.businessId, adminId: null, event: name, details: detail as object } }),
    prisma.platformAuditLog.create({ data: { adminId: null, action: `pesapal.${name}`, businessId: r.businessId, reason: String(detail.reason ?? name), details: detail as object } }),
  ]);
}

// Pesapal gives the same id for the same address, so this is only a per-process cache of that answer.
const ipnIds = new Map<string, string>();
async function ipnId(cfg: PlatformPesapalConfig, base: string): Promise<string> {
  const url = `${base}/api/platform-callbacks/pesapal`;
  const key = `${cfg.creds.cacheId}|${url}`;
  const hit = ipnIds.get(key);
  if (hit) return hit;
  const out = await registerIpn(cfg.creds, url);
  if (!out.ok) throw new AppError(503, `Pesapal did not accept nexaPOS's notification address: ${out.message}`);
  ipnIds.set(key, out.ipnId);
  return out.ipnId;
}

/** Starts a checkout: the server decides the amount and gets Pesapal's page address for the owner to pay on. */
export async function createRequest(businessId: bigint, userId: bigint | null, periodsRaw: unknown) {
  const cfg = platformPesapalConfig();
  if (!cfg) throw new AppError(503, "Paying by card from here is not set up yet. Pay nexaPOS directly and send us the reference.");
  const base = callbackBase();
  const sub = await prisma.platformSubscription.findUnique({ where: { businessId }, include: { business: { select: { name: true } } } });
  if (!sub) throw new AppError(404, "Your business has no subscription to pay for yet.");
  const periods = sub.billingCycle === "one_time" ? 1 : periodsRaw === undefined || periodsRaw === "" ? 1 : Number(periodsRaw);
  if (!Number.isInteger(periods) || periods < 1 || periods > 12) throw new AppError(400, "Choose between 1 and 12 periods to pay for");
  const amount = Math.round(Number(sub.agreedPrice) * periods * 100) / 100;
  if (amount <= 0) throw new AppError(409, "There is nothing to pay on this subscription.");

  const [cnt] = await prisma.$queryRaw<{ n: number }[]>`select count(*)::int as n from platform_pesapal_requests where business_id = ${businessId} and created_at > now() - interval '1 hour'`;
  if ((cnt?.n ?? 0) >= 5) throw new AppError(429, "Too many payment attempts in the last hour. Please wait, or contact nexaPOS.");

  const reference = `NXP-${crypto.randomBytes(12).toString("hex")}`;
  const { payment, req } = await prisma.$transaction(async (tx) => {
    const p = await tx.platformPayment.create({
      data: {
        businessId, businessName: sub.business.name, planName: sub.planName, amount, expectedAmount: amount, currency: sub.currency, method: "card", reference: null,
        billingCycle: sub.billingCycle, periods, paidAt: new Date(), note: "Pesapal checkout started from the business's Subscription screen", recordedBy: null,
      },
    });
    const [row] = await tx.$queryRawUnsafe<{ id: bigint }[]>(`insert into platform_pesapal_requests (business_id, payment_id, user_id, amount, merchant_reference) values ($1,$2,$3,$4,$5) returning id`, businessId, p.id, userId, amount, reference);
    return { payment: p, req: { id: row!.id } };
  });

  const fail = async (message: string) => {
    await move(req.id, ["initiated", "sent"], { status: "failed", resultDesc: message.slice(0, 200) });
    await prisma.platformPayment.updateMany({ where: { id: payment.id, status: "pending" }, data: { status: "rejected", decidedAt: new Date(), decidedBy: null, decisionReason: `Pesapal: ${message}`.slice(0, 500) } });
  };
  try {
    const owner = userId ? await prisma.user.findUnique({ where: { id: userId }, select: { email: true } }) : null;
    const out = await submitOrder(cfg.creds, {
      merchantReference: reference, amountKes: amount.toFixed(2), description: `nexaPOS subscription: ${sub.planName}`.slice(0, 100),
      callbackUrl: `${base}/api/platform-callbacks/pesapal/return`, ipnId: await ipnId(cfg, base), phone: null, email: owner?.email ?? null, merchantName: sub.business.name,
    });
    if (out.kind === "rejected") { await fail(out.message); throw new AppError(422, `Pesapal did not accept the order: ${out.message}`); }
    await move(req.id, ["initiated"], { status: "sent", orderTrackingId: out.orderTrackingId, redirectUrl: out.redirectUrl.slice(0, 500) });
    return present(await byId(req.id));
  } catch (e) {
    if (e instanceof AppError) { if (e.status === 503) await fail("could not register with Pesapal"); throw e; }
    if (e instanceof PesapalAuthError) { await fail("platform credentials rejected"); throw new AppError(503, "Card payments are temporarily unavailable. Please contact nexaPOS."); }
    if (e instanceof PesapalNetworkError) { await fail("could not reach Pesapal"); throw new AppError(503, "Could not reach Pesapal. Please try again in a moment."); }
    throw e;
  }
}

async function settleSuccess(r: Req, code: string | null, payMethod: string | null, paid: number, via: string): Promise<void> {
  const reference = code ?? `PESAPAL:${r.orderTrackingId}`;
  try {
    const payment = await prisma.platformPayment.findUniqueOrThrow({ where: { id: r.paymentId } });
    await approvePayment(null, payment.publicId, `Pesapal payment confirmed by Pesapal (${via})`, { reference });
  } catch (e) {
    if (e instanceof AppError && e.status === 409) { /* already approved by an earlier call: fine */ }
    else if ((e as { code?: string })?.code === "P2002") {
      await move(r.id, ["initiated", "sent"], { status: "review", resultDesc: "Confirmation code already used on another payment" });
      await trail(r, "needs_review", { reason: "Confirmation code already used on another payment", code });
      return;
    } else throw e;
  }
  await move(r.id, ["initiated", "sent", "review"], { status: "paid", confirmationCode: code, paidAmount: paid, payMethod, resultDesc: null });
}

async function settleFailure(r: Req, message: string): Promise<void> {
  const changed = await move(r.id, ["sent"], { status: "failed", resultDesc: message.slice(0, 200) });
  if (changed === 0) return;
  await prisma.platformPayment.updateMany({ where: { id: r.paymentId, status: "pending" }, data: { status: "rejected", decidedAt: new Date(), decidedBy: null, decisionReason: `Pesapal: ${message}`.slice(0, 500) } });
  await trail(r, "payment_failed", { reason: message });
}

/** Asks Pesapal directly. This, never a redirect or a notification, is what proves payment or failure. */
async function refresh(r: Req): Promise<Req> {
  const cfg = platformPesapalConfig();
  if (!cfg || r.status !== "sent" || !r.orderTrackingId) return r;
  try {
    const q = await getTransactionStatus(cfg.creds, r.orderTrackingId);
    await prisma.$executeRaw`update platform_pesapal_requests set last_checked_at = now() where id = ${r.id}`;
    if (q.kind === "completed") {
      const exact = q.merchantReference === r.merchantReference && q.currency === "KES" && Math.abs(q.amount - Number(r.amount)) < 0.005;
      if (!exact) {
        await move(r.id, ["sent"], { status: "review", paidAmount: Number.isFinite(q.amount) ? q.amount : null, resultDesc: "Paid amount, currency or order differs from what was asked" });
        await trail(r, "needs_review", { reason: "Paid amount, currency or order differs from what was asked", asked: Number(r.amount), paid: q.amount, currency: q.currency });
      } else await settleSuccess(r, q.confirmationCode, q.payMethod, q.amount, "status check");
    } else if (q.kind === "failed") await settleFailure(r, q.message);
    else if (q.kind === "reversed") {
      await move(r.id, ["sent"], { status: "review", resultDesc: q.message.slice(0, 200) });
      await trail(r, "needs_review", { reason: q.message });
    } else if (Date.now() - r.createdAt.getTime() > GIVE_UP_MINUTES * 60_000) {
      await move(r.id, ["sent"], { status: "review", resultDesc: "No answer from Pesapal" });
      await trail(r, "needs_review", { reason: `No answer from Pesapal after ${GIVE_UP_MINUTES} minutes. The payment stays pending for a decision.` });
    }
  } catch (e) {
    if (!(e instanceof PesapalNetworkError) && !(e instanceof PesapalAuthError)) throw e; // a Pesapal hiccup just means "ask again later"
  }
  return byId(r.id);
}

/** The owner's screen polls this while the Pesapal page is open. Scoped to the caller's own business. */
export async function getRequest(businessId: bigint, publicId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(publicId)) throw new AppError(404, "Payment not found");
  const row = (await prisma.$queryRawUnsafe<Req[]>(`select ${COLS} from platform_pesapal_requests where public_id = $1::uuid and business_id = $2`, publicId, businessId))[0];
  if (!row) throw new AppError(404, "Payment not found");
  const recently = row.lastCheckedAt && Date.now() - row.lastCheckedAt.getTime() < 6_000;
  return present(!recently && row.status === "sent" ? await refresh(row) : row);
}

/**
 * Pesapal's notification (IPN, a GET). It carries only an order id and our reference, so it can do nothing but trigger a
 * status check; nothing is paid until Pesapal's own answer says so. Unknown orders are acknowledged and ignored.
 */
export async function handleIpn(orderTrackingId: unknown, merchantReference: unknown): Promise<void> {
  if (typeof orderTrackingId !== "string" || typeof merchantReference !== "string" || orderTrackingId.length > 100 || merchantReference.length > 50) return;
  const row = (await prisma.$queryRawUnsafe<Req[]>(`select ${COLS} from platform_pesapal_requests where order_tracking_id = $1 and merchant_reference = $2`, orderTrackingId, merchantReference))[0];
  if (row && row.status === "sent") await refresh(row);
}
