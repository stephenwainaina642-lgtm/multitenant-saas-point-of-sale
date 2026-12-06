import { providerBase, providerFetch } from "../http.js";
import type { Environment } from "../types.js";

export type DarajaCreds = {
  environment: Environment;
  consumerKey: string;
  consumerSecret: string;
  passkey: string;
  shortcode: string;
  /** Cache key: changes whenever the saved credentials change, so a stale token is never reused. */
  cacheId: string;
};

export class DarajaNetworkError extends Error {}
export class DarajaAuthError extends Error {}

const tokens = new Map<string, { token: string; expires: number }>();

async function accessToken(c: DarajaCreds): Promise<string> {
  const hit = tokens.get(c.cacheId);
  if (hit && hit.expires > Date.now() + 60_000) return hit.token;
  const basic = Buffer.from(`${c.consumerKey}:${c.consumerSecret}`).toString("base64");
  let r;
  try {
    r = await providerFetch(`${providerBase("mpesa", c.environment)}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${basic}`, Accept: "application/json" },
    });
  } catch {
    throw new DarajaNetworkError("Could not reach Safaricom");
  }
  if (r.status !== 200 || typeof r.json?.access_token !== "string") throw new DarajaAuthError("Safaricom rejected the saved credentials");
  const seconds = Number(r.json.expires_in) || 3599;
  tokens.set(c.cacheId, { token: r.json.access_token, expires: Date.now() + seconds * 1000 });
  return r.json.access_token;
}

/** Daraja wants Nairobi time as YYYYMMDDHHmmss. */
export function darajaTimestamp(now = new Date()): string {
  return new Date(now.getTime() + 3 * 3600_000).toISOString().replace(/\D/g, "").slice(0, 14);
}
const password = (c: DarajaCreds, ts: string) => Buffer.from(`${c.shortcode}${c.passkey}${ts}`).toString("base64");

async function post(c: DarajaCreds, path: string, body: object) {
  const token = await accessToken(c);
  try {
    return await providerFetch(`${providerBase("mpesa", c.environment)}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new DarajaNetworkError("Could not reach Safaricom");
  }
}

export type StkPushInput = {
  amountKes: number; phone: string; partyB: string; transactionType: string;
  callbackUrl: string; accountReference: string; description: string;
};
export type StkPushOutcome =
  | { kind: "accepted"; checkoutRequestId: string; merchantRequestId: string }
  | { kind: "rejected"; message: string };

/** Asks Safaricom to show the payment prompt on the customer's phone. Accepted != paid. */
export async function stkPush(c: DarajaCreds, i: StkPushInput): Promise<StkPushOutcome> {
  const ts = darajaTimestamp();
  const r = await post(c, "/mpesa/stkpush/v1/processrequest", {
    BusinessShortCode: c.shortcode,
    Password: password(c, ts),
    Timestamp: ts,
    TransactionType: i.transactionType,
    Amount: i.amountKes,
    PartyA: i.phone,
    PartyB: i.partyB,
    PhoneNumber: i.phone,
    CallBackURL: i.callbackUrl,
    AccountReference: i.accountReference,
    TransactionDesc: i.description,
  });
  if (r.status === 200 && String(r.json?.ResponseCode) === "0" && typeof r.json?.CheckoutRequestID === "string") {
    return { kind: "accepted", checkoutRequestId: r.json.CheckoutRequestID, merchantRequestId: String(r.json.MerchantRequestID ?? "") };
  }
  if (r.status >= 500) throw new DarajaNetworkError("Safaricom is unavailable");
  const msg = String(r.json?.errorMessage ?? r.json?.ResponseDescription ?? r.json?.CustomerMessage ?? "Safaricom did not accept the request");
  return { kind: "rejected", message: msg.slice(0, 180) };
}

export type StkQueryOutcome =
  | { kind: "success" }
  | { kind: "failed"; resultCode: number; message: string }
  | { kind: "processing" };

/** Asks Safaricom directly what happened to a push. This, not a callback, is what proves payment. */
export async function stkQuery(c: DarajaCreds, checkoutRequestId: string): Promise<StkQueryOutcome> {
  const ts = darajaTimestamp();
  const r = await post(c, "/mpesa/stkpushquery/v1/query", {
    BusinessShortCode: c.shortcode, Password: password(c, ts), Timestamp: ts, CheckoutRequestID: checkoutRequestId,
  });
  if (r.status === 200 && String(r.json?.ResponseCode) === "0" && r.json?.ResultCode !== undefined) {
    const code = Number(r.json.ResultCode);
    if (code === 0) return { kind: "success" };
    return { kind: "failed", resultCode: code, message: String(r.json.ResultDesc ?? "Payment was not completed").slice(0, 180) };
  }
  // Daraja answers an unfinished push with an error ("being processed"), so anything else is "not decided yet".
  return { kind: "processing" };
}

export type RegisterUrlsOutcome = { ok: true } | { ok: false; message: string };

/**
 * Tells Safaricom where to send payment notifications for a shortcode. In production this is effectively one-time per
 * shortcode (Safaricom refuses to overwrite URLs that are already registered), so callers must make that clear first.
 */
export async function registerC2bUrls(c: DarajaCreds, confirmationUrl: string, validationUrl: string): Promise<RegisterUrlsOutcome> {
  const r = await post(c, "/mpesa/c2b/v1/registerurl", {
    ShortCode: c.shortcode, ResponseType: "Completed", ConfirmationURL: confirmationUrl, ValidationURL: validationUrl,
  });
  if (r.status >= 500) throw new DarajaNetworkError("Safaricom is unavailable");
  if (r.status === 200 && String(r.json?.ResponseCode ?? r.json?.ResponseDescription).toLowerCase().match(/^(0|success)/)) return { ok: true };
  return { ok: false, message: String(r.json?.errorMessage ?? r.json?.ResponseDescription ?? "Safaricom did not accept the notification addresses").slice(0, 200) };
}

/** Sandbox only: asks Safaricom to pretend a customer paid, so the notification path can be tried. */
export async function simulateC2b(c: DarajaCreds, amountKes: number, billRef: string, commandId: string): Promise<RegisterUrlsOutcome> {
  const r = await post(c, "/mpesa/c2b/v1/simulate", {
    ShortCode: c.shortcode, CommandID: commandId, Amount: amountKes, Msisdn: "254708374149", BillRefNumber: billRef,
  });
  if (r.status >= 500) throw new DarajaNetworkError("Safaricom is unavailable");
  if (r.status === 200 && String(r.json?.ResponseCode ?? r.json?.ResponseDescription).toLowerCase().match(/^(0|accept|success)/)) return { ok: true };
  return { ok: false, message: String(r.json?.errorMessage ?? r.json?.ResponseDescription ?? "Safaricom did not accept the test payment").slice(0, 200) };
}


/** Proves the saved consumer key and secret work (fetches a token). Used by "test connection" for payouts. */
export async function darajaCheck(c: DarajaCreds): Promise<void> {
  await accessToken(c);
}

export type B2cInput = {
  originatorId: string; initiator: string; securityCredential: string; amountKes: number; phone: string;
  resultUrl: string; timeoutUrl: string; remarks: string; occasion: string;
};
export type B2cOutcome =
  | { kind: "accepted"; conversationId: string }
  | { kind: "rejected"; message: string }
  /** Nothing reached Safaricom's payment endpoint: safe to try again. */
  | { kind: "not_sent"; message: string }
  /** The request may or may not have been processed. Never retry blindly: money could be sent twice. */
  | { kind: "unknown"; message: string };

/** Asks Safaricom to send salary from the business's B2C shortcode to a phone. Accepted != paid; the result callback says if it was. */
export async function b2cPayment(c: DarajaCreds, i: B2cInput): Promise<B2cOutcome> {
  let token: string;
  try {
    token = await accessToken(c);
  } catch (e) {
    return { kind: "not_sent", message: e instanceof DarajaAuthError ? "Safaricom rejected the saved payout credentials" : "Could not reach Safaricom" };
  }
  const path = process.env.MPESA_B2C_PATH || "/mpesa/b2c/v3/paymentrequest";
  let r;
  try {
    r = await providerFetch(`${providerBase("mpesa", c.environment)}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        OriginatorConversationID: i.originatorId, InitiatorName: i.initiator, SecurityCredential: i.securityCredential,
        CommandID: "SalaryPayment", Amount: i.amountKes, PartyA: c.shortcode, PartyB: i.phone,
        Remarks: i.remarks, QueueTimeOutURL: i.timeoutUrl, ResultURL: i.resultUrl, Occasion: i.occasion,
      }),
    });
  } catch {
    return { kind: "unknown", message: "Lost contact with Safaricom after sending the request" };
  }
  if (r.status === 200 && String(r.json?.ResponseCode) === "0") return { kind: "accepted", conversationId: String(r.json?.ConversationID ?? "") };
  if (r.status >= 500) return { kind: "unknown", message: "Safaricom answered with an error after the request was sent" };
  return { kind: "rejected", message: String(r.json?.errorMessage ?? r.json?.ResponseDescription ?? "Safaricom did not accept the payment").slice(0, 180) };
}
