import crypto from "node:crypto";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { DarajaAuthError, DarajaNetworkError, stkPush, stkQuery, type DarajaCreds } from "../modules/integrations/providers/mpesa/daraja.js";
import { callbackBase, normalizePhone } from "../modules/integrations/mpesa-payments.service.js";
import { approvePayment } from "./billing.js";

/**
 * nexaPOS's OWN M-Pesa, used to collect subscription payments from businesses. Completely separate from the M-Pesa
 * each business connects to take money from ITS customers: the credentials live only in the server's environment
 * variables (never in the database, never in the browser, never in a response), so the platform owner sets them on
 * the host and nobody can read them back.
 *
 * Safety, in the same spirit as the business flow:
 *  - The price is computed here from the subscription; the browser only says which phone to ask.
 *  - A callback is only a hint. A payment is approved only after Safaricom's own status query says it succeeded.
 *  - Approval goes through approvePayment, which claims the payment in one statement, so a callback arriving twice,
 *    a callback plus a poll, or a retry can never extend the subscription twice.
 *  - Anything unclear (amount mismatch, a receipt that was already used, no answer for a long time) is left PENDING for
 *    the platform owner to decide by hand. Money is never silently dropped and never silently credited.
 */

export type PlatformMpesaConfig = { creds: DarajaCreds; type: "paybill" | "till"; partyB: string; transactionType: string };

/** Reads the platform's M-Pesa settings from the environment. Returns null when they are not all present. */
export function platformMpesaConfig(env: NodeJS.ProcessEnv = process.env): PlatformMpesaConfig | null {
  const key = env.PLATFORM_MPESA_CONSUMER_KEY?.trim();
  const secret = env.PLATFORM_MPESA_CONSUMER_SECRET?.trim();
  const shortcode = env.PLATFORM_MPESA_SHORTCODE?.trim();
  const passkey = env.PLATFORM_MPESA_PASSKEY?.trim();
  if (!key || !secret || !shortcode || !passkey) return null;
  const environment = env.PLATFORM_MPESA_ENV?.trim() === "production" ? "production" : "sandbox";
  const type = env.PLATFORM_MPESA_TYPE?.trim() === "till" ? "till" : "paybill";
  const till = env.PLATFORM_MPESA_TILL?.trim();
  return {
    creds: { environment, consumerKey: key, consumerSecret: secret, passkey, shortcode, cacheId: crypto.createHash("sha256").update(`${key}:${secret}:${shortcode}:${environment}`).digest("hex") },
    type,
    partyB: type === "till" ? till || shortcode : shortcode,
    transactionType: type === "till" ? "CustomerBuyGoodsOnline" : "CustomerPayBillOnline",
  };
}

/** What the Super Admin may see about the setup: never a key, secret or passkey. */
export function platformMpesaStatus() {
  const c = platformMpesaConfig();
  let callbackReady = true;
  try { callbackBase(); } catch { callbackReady = false; }
  return {
    configured: Boolean(c), environment: c?.creds.environment ?? null, type: c?.type ?? null,
    shortcodeEnd: c ? c.creds.shortcode.slice(-3) : null, callbackReady,
    missing: ["PLATFORM_MPESA_CONSUMER_KEY", "PLATFORM_MPESA_CONSUMER_SECRET", "PLATFORM_MPESA_SHORTCODE", "PLATFORM_MPESA_PASSKEY"].filter((k) => !process.env[k]?.trim()),
  };
}

const sha256 = (v: string) => crypto.createHash("sha256").update(v).digest("hex");
const present = (r: { publicId: string; status: string; amount: unknown; resultDesc: string | null; callbackReceipt: string | null; createdAt: Date }) => ({
  id: r.publicId, status: r.status, amount: Number(r.amount), message: r.resultDesc, receipt: r.callbackReceipt, createdAt: r.createdAt,
});
type Req = NonNullable<Awaited<ReturnType<typeof prisma.platformMpesaRequest.findFirst>>>;

const OPEN_MINUTES = 5; // a push is considered "still on the phone" for this long
const GIVE_UP_MINUTES = 20; // after this with no answer it is left for the platform owner to settle by hand

/** Records a system decision (no admin): history event plus audit row. */
async function trail(r: Req, name: string, detail: Record<string, unknown>) {
  await prisma.$transaction([
    prisma.platformSubscriptionEvent.create({ data: { businessId: r.businessId, adminId: null, event: name, details: detail as object } }),
    prisma.platformAuditLog.create({ data: { adminId: null, action: `mpesa.${name}`, businessId: r.businessId, reason: String(detail.reason ?? name), details: detail as object } }),
  ]);
}

/** Starts a payment: the owner enters a phone, the server decides the amount and asks Safaricom to prompt that phone. */
export async function createRequest(businessId: bigint, userId: bigint | null, phoneRaw: unknown, periodsRaw: unknown) {
  const cfg = platformMpesaConfig();
  if (!cfg) throw new AppError(503, "Paying by M-Pesa from here is not set up yet. Pay nexaPOS directly and send us the reference.");
  const base = callbackBase();
  const phone = normalizePhone(phoneRaw);
  const sub = await prisma.platformSubscription.findUnique({ where: { businessId }, include: { business: { select: { name: true } } } });
  if (!sub) throw new AppError(404, "Your business has no subscription to pay for yet.");
  const periods = sub.billingCycle === "one_time" ? 1 : periodsRaw === undefined || periodsRaw === "" ? 1 : Number(periodsRaw);
  if (!Number.isInteger(periods) || periods < 1 || periods > 12) throw new AppError(400, "Choose between 1 and 12 periods to pay for");
  const amount = Math.round(Number(sub.agreedPrice) * periods * 100) / 100;
  if (amount <= 0) throw new AppError(409, "There is nothing to pay on this subscription.");
  if (!Number.isInteger(amount)) throw new AppError(409, "M-Pesa can only take whole shillings and your price has cents. Please contact nexaPOS to pay another way.");

  const since = new Date(Date.now() - 3600_000);
  const recent = await prisma.platformMpesaRequest.findMany({ where: { businessId, createdAt: { gt: since } }, select: { status: true, createdAt: true } });
  if (recent.length >= 5) throw new AppError(429, "Too many payment requests in the last hour. Please wait, or contact nexaPOS.");
  if (recent.some((r) => r.status === "sent" && Date.now() - r.createdAt.getTime() < OPEN_MINUTES * 60_000)) {
    throw new AppError(409, "A payment request is already waiting on a phone. Finish it, or wait a few minutes to try again.");
  }

  const token = crypto.randomBytes(32).toString("base64url");
  const { payment, req } = await prisma.$transaction(async (tx) => {
    const p = await tx.platformPayment.create({
      data: {
        businessId, businessName: sub.business.name, planName: sub.planName, amount, expectedAmount: amount, currency: sub.currency, method: "mpesa", reference: null,
        billingCycle: sub.billingCycle, periods, paidAt: new Date(), note: "M-Pesa prompt sent from the business's Subscription screen", recordedBy: null,
      },
    });
    const r = await tx.platformMpesaRequest.create({ data: { businessId, paymentId: p.id, userId, phone, amount, callbackTokenHash: sha256(token) } });
    return { payment: p, req: r };
  });

  const fail = async (message: string, hard: boolean) => {
    await prisma.platformMpesaRequest.update({ where: { id: req.id }, data: { status: "failed", resultDesc: message.slice(0, 200), updatedAt: new Date() } });
    await prisma.platformPayment.updateMany({ where: { id: payment.id, status: "pending" }, data: { status: "rejected", decidedAt: new Date(), decidedBy: null, decisionReason: `M-Pesa: ${message}`.slice(0, 500) } });
    return hard;
  };
  try {
    const out = await stkPush(cfg.creds, {
      amountKes: amount, phone, partyB: cfg.partyB, transactionType: cfg.transactionType,
      callbackUrl: `${base}/api/platform-callbacks/mpesa/${token}`, accountReference: "nexaPOS", description: "Subscription",
    });
    if (out.kind === "rejected") {
      await fail(out.message, false);
      throw new AppError(422, `Safaricom did not accept the request: ${out.message}`);
    }
    const updated = await prisma.platformMpesaRequest.update({ where: { id: req.id }, data: { status: "sent", checkoutRequestId: out.checkoutRequestId, merchantRequestId: out.merchantRequestId, updatedAt: new Date() } });
    return present(updated);
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (e instanceof DarajaAuthError) { await fail("platform credentials rejected", true); throw new AppError(503, "M-Pesa payments are temporarily unavailable. Please contact nexaPOS."); }
    if (e instanceof DarajaNetworkError) { await fail("could not reach Safaricom", true); throw new AppError(503, "Could not reach Safaricom. Please try again in a moment."); }
    throw e;
  }
}

/** The only place a request turns into an approved payment. Safe to call any number of times. */
async function settleSuccess(r: Req, receipt: string | null, via: string): Promise<void> {
  const reference = receipt ?? `STK:${r.checkoutRequestId}`;
  try {
    const payment = await prisma.platformPayment.findUniqueOrThrow({ where: { id: r.paymentId } });
    await approvePayment(null, payment.publicId, `M-Pesa payment confirmed by Safaricom (${via})`, { reference });
  } catch (e) {
    if (e instanceof AppError && e.status === 409) { /* already approved by an earlier call: fine */ }
    else if ((e as { code?: string })?.code === "P2002") {
      // This receipt number is already attached to another payment. Do not credit; a human decides.
      await prisma.platformMpesaRequest.updateMany({ where: { id: r.id, status: { in: ["initiated", "sent"] } }, data: { status: "review", resultDesc: "Receipt already used on another payment", updatedAt: new Date() } });
      await trail(r, "needs_review", { reason: "Receipt already used on another payment", receipt });
      return;
    } else throw e;
  }
  await prisma.platformMpesaRequest.updateMany({ where: { id: r.id, status: { in: ["initiated", "sent", "review"] } }, data: { status: "paid", ...(receipt ? { callbackReceipt: receipt } : {}), resultCode: 0, resultDesc: "Paid", updatedAt: new Date() } });
}

async function settleFailure(r: Req, code: number, message: string): Promise<void> {
  const done = await prisma.platformMpesaRequest.updateMany({ where: { id: r.id, status: "sent" }, data: { status: "failed", resultCode: code, resultDesc: message.slice(0, 200), updatedAt: new Date() } });
  if (done.count === 0) return;
  await prisma.platformPayment.updateMany({ where: { id: r.paymentId, status: "pending" }, data: { status: "rejected", decidedAt: new Date(), decidedBy: null, decisionReason: `M-Pesa: ${message}`.slice(0, 500) } });
  await trail(r, "payment_failed", { reason: message, resultCode: code });
}

/** Asks Safaricom directly. This, never a callback or a browser, is what proves payment or failure. */
async function refresh(r: Req): Promise<Req> {
  const cfg = platformMpesaConfig();
  if (!cfg || r.status !== "sent" || !r.checkoutRequestId) return r;
  try {
    const q = await stkQuery(cfg.creds, r.checkoutRequestId);
    await prisma.platformMpesaRequest.update({ where: { id: r.id }, data: { lastCheckedAt: new Date() } });
    if (q.kind === "success") {
      // Only believe a callback's receipt and amount when the amount is what we asked for.
      const claimOk = r.callbackReceipt && (r.callbackAmount === null || Number(r.callbackAmount) === Number(r.amount));
      if (r.callbackReceipt && !claimOk) {
        await prisma.platformMpesaRequest.updateMany({ where: { id: r.id, status: "sent" }, data: { status: "review", resultDesc: "Amount paid differs from the amount asked", updatedAt: new Date() } });
        await trail(r, "needs_review", { reason: "Amount paid differs from the amount asked", asked: Number(r.amount), paid: Number(r.callbackAmount) });
      } else await settleSuccess(r, claimOk ? r.callbackReceipt : null, "status check");
    } else if (q.kind === "failed") await settleFailure(r, q.resultCode, q.message);
    else if (Date.now() - r.createdAt.getTime() > GIVE_UP_MINUTES * 60_000) {
      await prisma.platformMpesaRequest.updateMany({ where: { id: r.id, status: "sent" }, data: { status: "review", resultDesc: "No answer from Safaricom", updatedAt: new Date() } });
      await trail(r, "needs_review", { reason: "No answer from Safaricom after 20 minutes. The payment stays pending for a decision." });
    }
  } catch (e) {
    if (!(e instanceof DarajaNetworkError) && !(e instanceof DarajaAuthError)) throw e; // a Safaricom hiccup just means "ask again later"
  }
  return prisma.platformMpesaRequest.findUniqueOrThrow({ where: { id: r.id } });
}

/** The owner's screen polls this while the prompt is on the phone. Scoped to the caller's own business. */
export async function getRequest(businessId: bigint, publicId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(publicId)) throw new AppError(404, "Payment request not found");
  const row = await prisma.platformMpesaRequest.findFirst({ where: { publicId, businessId } });
  if (!row) throw new AppError(404, "Payment request not found");
  const recently = row.lastCheckedAt && Date.now() - row.lastCheckedAt.getTime() < 6_000;
  return present(!recently && row.status === "sent" ? await refresh(row) : row);
}

/**
 * Safaricom's callback. The secret token in the URL finds the request; the checkout id must match too. The callback
 * can only record what it CLAIMS (receipt, amount) and trigger a status check: nothing is paid until Safaricom's own
 * status query agrees. Unknown tokens get a 404 and touch nothing.
 */
export async function handleCallback(token: string, body: any): Promise<boolean> {
  if (typeof token !== "string" || token.length < 20 || token.length > 100) return false;
  const row = await prisma.platformMpesaRequest.findUnique({ where: { callbackTokenHash: sha256(token) } });
  if (!row) return false;
  const cb = body?.Body?.stkCallback;
  if (!cb || typeof cb.CheckoutRequestID !== "string" || cb.CheckoutRequestID !== row.checkoutRequestId || !Number.isInteger(Number(cb.ResultCode))) return true; // answered, ignored
  const items: { Name?: string; Value?: unknown }[] = Array.isArray(cb.CallbackMetadata?.Item) ? cb.CallbackMetadata.Item : [];
  const receiptRaw = items.find((i) => i.Name === "MpesaReceiptNumber")?.Value;
  const receipt = typeof receiptRaw === "string" && /^[A-Z0-9]{8,14}$/.test(receiptRaw) ? receiptRaw : null;
  const paid = Number(items.find((i) => i.Name === "Amount")?.Value);
  if (Number(cb.ResultCode) === 0 && receipt && row.status === "sent") {
    const claimed = await prisma.platformMpesaRequest.update({ where: { id: row.id }, data: { callbackReceipt: receipt, callbackAmount: Number.isFinite(paid) ? paid : null, updatedAt: new Date() } });
    await refresh(claimed);
  } else if (row.status === "sent") await refresh(row);
  return true;
}
