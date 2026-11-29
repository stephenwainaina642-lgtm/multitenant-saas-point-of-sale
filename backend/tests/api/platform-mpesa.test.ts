import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { startServer, waitForHealth, type RunningServer } from "../support/server.js";
import { addEmployee, registerTenant, type Tenant } from "../support/seed.js";

const cfg = loadTestConfig();
const PORT = cfg.apiPort + 7;
const NOCFG_PORT = cfg.apiPort + 8;
const FAKE = cfg.apiPort + 9;
const KEY = "PlatformConsumerKey123456", SECRET = "PlatformConsumerSecret-98765", PASSKEY = "platform-passkey-abcdef0123456789";
const BASE = `http://localhost:${PORT}/api`;

type Push = { body: any; callbackUrl: string; checkoutId: string };
const pushes: Push[] = [];
const queryState = new Map<string, string>();
let fake: http.Server;
let counter = 0;
const startFake = () => {
  fake = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const send = (code: number, o: object) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      const body = raw ? JSON.parse(raw) : {};
      if (req.url?.startsWith("/oauth/v1/generate")) {
        const [k, s] = Buffer.from((req.headers.authorization ?? "").replace("Basic ", ""), "base64").toString().split(":");
        return k === KEY && s === SECRET ? send(200, { access_token: "tok", expires_in: "3599" }) : send(400, {});
      }
      if (req.headers.authorization !== "Bearer tok") return send(401, {});
      if (req.url === "/mpesa/stkpush/v1/processrequest") {
        if (body.PhoneNumber === "254711000002") return send(400, { errorMessage: "Bad Request - Invalid PhoneNumber" });
        const checkoutId = `ws_CO_${++counter}_${Date.now()}`;
        pushes.push({ body, callbackUrl: body.CallBackURL, checkoutId });
        return send(200, { MerchantRequestID: `mr-${counter}`, CheckoutRequestID: checkoutId, ResponseCode: "0", ResponseDescription: "Success" });
      }
      if (req.url === "/mpesa/stkpushquery/v1/query") {
        const st = queryState.get(body.CheckoutRequestID);
        if (!st) return send(500, { errorMessage: "The transaction is being processed" });
        return send(200, { ResponseCode: "0", ResultCode: st === "success" ? "0" : st, ResultDesc: st === "success" ? "ok" : "Request cancelled by user" });
      }
      send(404, {});
    });
  });
  return new Promise<void>((r) => fake.listen(FAKE, r));
};

const call = async (method: string, path: string, t: Tenant | null, body?: unknown, base = BASE) => {
  const headers: Record<string, string> = { "Content-Type": "application/json", "X-Auth-Mode": "bearer" };
  if (t) { headers.Authorization = `Bearer ${t.token}`; headers["X-Business-ID"] = t.businessPublicId; }
  const res = await fetch(`${base}${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as any };
};
const last = () => pushes[pushes.length - 1]!;
const callbackTo = (p: Push, stk: object, path?: string) =>
  fetch(path ?? p.callbackUrl.replace(/^https?:\/\/[^/]+/, `http://localhost:${PORT}`), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ Body: { stkCallback: { MerchantRequestID: "x", CheckoutRequestID: p.checkoutId, ...stk } } }),
  });
const success = (amount: number, receipt: string) => ({ ResultCode: 0, ResultDesc: "ok", CallbackMetadata: { Item: [{ Name: "Amount", Value: amount }, { Name: "MpesaReceiptNumber", Value: receipt }, { Name: "PhoneNumber", Value: 254712345678 }] } });
const subscribe = (t: Tenant, price = 2500, cycle = "monthly") =>
  query(`insert into platform_subscriptions(business_id, plan_name, status, billing_cycle, agreed_price, grace_days) values ($1,'Starter','pending_payment',$2,$3,7)`, [t.businessId, cycle, price]);
const pays = (t: Tenant) => query<any>(`select status, reference, receipt_no, amount::float as amount, period_to from platform_payments where business_id = $1 order by id`, [t.businessId]);
const subOf = (t: Tenant) => query<any>(`select status, current_period_end from platform_subscriptions where business_id = $1`, [t.businessId]).then((r) => r[0]);
const pay = (t: Tenant, body: Record<string, unknown> = { phone: "0712345678" }) => call("POST", "/billing/mpesa", t, body);

describe("nexaPOS's own M-Pesa for subscription payments", () => {
  let server: RunningServer, bare: RunningServer;
  let owner: Tenant, other: Tenant, worker: Tenant, nosub: Tenant;

  beforeAll(async () => {
    await resetData();
    await startFake();
    const common = { INTEGRATIONS_TEST_PROVIDER_BASE_URL: `http://localhost:${FAKE}`, PUBLIC_API_URL: `http://localhost:${PORT}` };
    server = startServer(PORT, { ...common, PLATFORM_MPESA_CONSUMER_KEY: KEY, PLATFORM_MPESA_CONSUMER_SECRET: SECRET, PLATFORM_MPESA_SHORTCODE: "174379", PLATFORM_MPESA_PASSKEY: PASSKEY, PLATFORM_MPESA_ENV: "sandbox", PLATFORM_PAY_LIMIT: "1000" });
    bare = startServer(NOCFG_PORT, { ...common, PLATFORM_MPESA_CONSUMER_KEY: "", PLATFORM_MPESA_CONSUMER_SECRET: "", PLATFORM_MPESA_SHORTCODE: "", PLATFORM_MPESA_PASSKEY: "" });
    await Promise.all([waitForHealth(`${BASE}/health`, 40_000, server), waitForHealth(`http://localhost:${NOCFG_PORT}/api/health`, 40_000, bare)]);
    owner = await registerTenant("Mpesa Pay Shop");
    other = await registerTenant("Other Pay Shop");
    nosub = await registerTenant("No Plan Shop");
    worker = await addEmployee(owner, "cashier");
    await subscribe(owner);
    await subscribe(other, 1000);
  }, 120_000);
  afterAll(async () => { await server?.stop(); await bare?.stop(); await new Promise((r) => fake?.close(r)); });

  it("says it is unavailable when the platform has no credentials, and asks Safaricom for nothing", async () => {
    const r = await call("POST", "/billing/mpesa", owner, { phone: "0712345678" }, `http://localhost:${NOCFG_PORT}/api`);
    expect(r.status).toBe(503);
    expect(r.body.message).toMatch(/not set up/);
    expect((await call("GET", "/billing", owner, undefined, `http://localhost:${NOCFG_PORT}/api`)).body.data.mpesaAvailable).toBe(false);
    expect(pushes.length).toBe(0);
  });

  it("is owner-only, needs a subscription, and validates the phone", async () => {
    expect((await pay(worker)).status).toBe(403);
    expect((await call("POST", "/billing/mpesa", null, { phone: "0712345678" })).status).toBe(401);
    expect((await pay(nosub)).status).toBe(404);
    for (const phone of ["12345", "0612345678", ""]) expect((await pay(owner, { phone })).status, phone).toBe(400);
    expect((await pay(owner, { phone: "0712345678", periods: 0 })).status).toBe(400);
    expect((await pay(owner, { phone: "0712345678", periods: 13 })).status).toBe(400);
    expect(pushes.length).toBe(0);
    expect((await call("GET", "/billing", owner)).body.data.mpesaAvailable).toBe(true);
  });

  it("decides the amount on the server and sends a correct prompt; asking is not paying", async () => {
    const r = await pay(owner, { phone: "+254 712 345 678", amount: 1, price: 1 }); // a client-supplied amount is ignored
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data).toMatchObject({ status: "sent", amount: 2500 });
    const text = JSON.stringify(r.body);
    expect(text).not.toContain(PASSKEY);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("callback");
    const b = last().body;
    expect(b).toMatchObject({ BusinessShortCode: "174379", TransactionType: "CustomerPayBillOnline", Amount: 2500, PartyA: "254712345678", PartyB: "174379" });
    const p = await pays(owner);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ status: "pending", amount: 2500, receipt_no: null });
    expect((await subOf(owner)).status).toBe("pending_payment");
    expect((await call("POST", "/products", owner, { name: "x", costPrice: 1, sellingPrice: 2, stockQuantity: 1 })).status).toBe(402);
  });

  it("refuses a second prompt while one is waiting on the phone", async () => {
    const r = await pay(owner);
    expect(r.status).toBe(409);
    expect(pushes.length).toBe(1);
  });

  it("ignores forged callbacks: wrong token, wrong checkout id, or a 'paid' claim Safaricom does not confirm", async () => {
    const p = last();
    expect((await callbackTo(p, success(2500, "QWE123RTY45"), `http://localhost:${PORT}/api/platform-callbacks/mpesa/${"x".repeat(43)}`)).status).toBe(404);
    expect((await callbackTo({ ...p, checkoutId: "ws_CO_other" }, success(2500, "QWE123RTY45"))).status).toBe(200);
    expect((await callbackTo(p, success(2500, "QWE123RTY45"))).status).toBe(200); // genuine-looking, but the status query says "still processing"
    expect((await pays(owner))[0].status).toBe("pending");
    expect((await subOf(owner)).status).toBe("pending_payment");
  });

  it("approves only when Safaricom's own status query confirms, once, with the receipt and a dated period", async () => {
    const p = last();
    queryState.set(p.checkoutId, "success");
    const results = await Promise.all([callbackTo(p, success(2500, "QWE123RTY45")), callbackTo(p, success(2500, "QWE123RTY45")), callbackTo(p, success(2500, "QWE123RTY45"))]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const rows = await pays(owner);
    expect(rows[0]).toMatchObject({ status: "approved", reference: "QWE123RTY45" });
    expect(rows[0].receipt_no).toMatch(/^RCT-\d{4}-\d{6}$/);
    const s = await subOf(owner);
    expect(s.status).toBe("active");
    const end = new Date(s.current_period_end).getTime() - Date.now();
    expect(end).toBeGreaterThan(27 * 86_400_000);
    expect(end).toBeLessThan(32 * 86_400_000);
    const ev = await query<{ n: number }>(`select count(*)::int as n from platform_subscription_events where business_id = $1 and event = 'payment_approved'`, [owner.businessId]);
    expect(ev[0]!.n).toBe(1); // three callbacks, one approval
    // later callbacks and polls change nothing
    const before = s.current_period_end.toISOString();
    await callbackTo(p, success(2500, "QWE123RTY45"));
    expect((await subOf(owner)).current_period_end.toISOString()).toBe(before);
    expect((await call("POST", "/products", owner, { name: "Works", costPrice: 1, sellingPrice: 2, stockQuantity: 1 })).status).toBe(201);
    const audit = await query<any>(`select admin_id, action from platform_audit_logs where business_id = $1 and action = 'payment.approve'`, [owner.businessId]);
    expect(audit).toHaveLength(1);
    expect(audit[0].admin_id).toBeNull(); // approved by the system, and recorded as such
  });

  it("the owner's poll sees the result, and only for their own business", async () => {
    const reqId = (await query<{ public_id: string }>(`select public_id from platform_mpesa_requests where business_id = $1`, [owner.businessId]))[0]!.public_id;
    const r = await call("GET", `/billing/mpesa/${reqId}`, owner);
    expect(r.body.data).toMatchObject({ status: "paid", receipt: "QWE123RTY45" });
    expect((await call("GET", `/billing/mpesa/${reqId}`, other)).status).toBe(404);
    expect((await call("GET", `/billing/mpesa/${reqId}`, worker)).status).toBe(403);
    expect((await call("GET", `/billing/mpesa/not-an-id`, owner)).status).toBe(404);
  });

  it("a poll alone (callback never arrives) also settles, using the checkout id as the reference", async () => {
    const r = await pay(other, { phone: "0722333444" });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const p = last();
    queryState.set(p.checkoutId, "success");
    const got = await call("GET", `/billing/mpesa/${r.body.data.id}`, other);
    expect(got.body.data.status).toBe("paid");
    const rows = await pays(other);
    expect(rows[0]).toMatchObject({ status: "approved", reference: `STK:${p.checkoutId}`, amount: 1000 });
    expect((await subOf(other)).status).toBe("active");
  });

  it("a cancelled prompt marks the request failed and rejects the payment, with no time added; the owner can try again", async () => {
    await query(`update platform_subscriptions set status = 'pending_payment', current_period_end = null where business_id = $1`, [owner.businessId]);
    await query(`update platform_mpesa_requests set status = 'failed' where business_id = $1`, [owner.businessId]);
    const r = await pay(owner);
    expect(r.status).toBe(201);
    const p = last();
    queryState.set(p.checkoutId, "1032");
    const got = await call("GET", `/billing/mpesa/${r.body.data.id}`, owner);
    expect(got.body.data.status).toBe("failed");
    const rows = await pays(owner);
    expect(rows[rows.length - 1]).toMatchObject({ status: "rejected" });
    expect((await subOf(owner)).current_period_end).toBeNull();
    expect((await pay(owner)).status).toBe(201); // a fresh attempt is allowed
  });

  it("an amount that differs from the request is held for a person, not credited", async () => {
    await query(`update platform_mpesa_requests set status = 'failed' where business_id = $1`, [other.businessId]);
    const r = await pay(other, { phone: "0722333444" });
    const p = last();
    queryState.set(p.checkoutId, "success");
    await callbackTo(p, success(500, "ZZZ111AAA22"));
    const got = await call("GET", `/billing/mpesa/${r.body.data.id}`, other);
    expect(got.body.data.status).toBe("review");
    const rows = await pays(other);
    expect(rows[rows.length - 1]).toMatchObject({ status: "pending" });
  });

  it("a receipt already used on another payment is held for review, not credited twice", async () => {
    await query(`update platform_mpesa_requests set status = 'failed' where business_id = $1`, [other.businessId]);
    await query(`update platform_payments set reference = 'DUP999AAA11', status = 'approved', receipt_no = 'RCT-TEST-1' where id = (select min(id) from platform_payments where business_id = $1)`, [other.businessId]);
    const r = await pay(other, { phone: "0722333444" });
    const p = last();
    queryState.set(p.checkoutId, "success");
    await callbackTo(p, success(1000, "DUP999AAA11"));
    expect((await call("GET", `/billing/mpesa/${r.body.data.id}`, other)).body.data.status).toBe("review");
  });

  it("rejection from Safaricom at the push step leaves a rejected payment and a clear message", async () => {
    await query(`update platform_mpesa_requests set status = 'failed' where business_id = $1`, [nosub.businessId]);
    await subscribe(nosub, 700);
    const r = await pay(nosub, { phone: "0711000002" });
    expect(r.status).toBe(422);
    expect(r.body.message).toMatch(/Invalid PhoneNumber/);
    expect((await pays(nosub))[0].status).toBe("rejected");
  });

  it("a price with cents is refused (M-Pesa takes whole shillings) and nothing is sent", async () => {
    const t = await registerTenant("Cents Shop");
    await subscribe(t, 1999.5);
    const before = pushes.length;
    const r = await pay(t);
    expect(r.status).toBe(409);
    expect(pushes.length).toBe(before);
  });

  it("limits how many prompts one business can ask for in an hour", async () => {
    const t = await registerTenant("Spam Shop");
    await subscribe(t, 100);
    for (let i = 0; i < 5; i++) {
      const r = await pay(t);
      expect(r.status, String(i)).toBe(201);
      await query(`update platform_mpesa_requests set status = 'failed' where business_id = $1`, [t.businessId]);
    }
    expect((await pay(t)).status).toBe(429);
  });
});
