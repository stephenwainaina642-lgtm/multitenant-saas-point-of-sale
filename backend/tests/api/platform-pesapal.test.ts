import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { startServer, waitForHealth, type RunningServer } from "../support/server.js";
import { addEmployee, registerTenant, type Tenant } from "../support/seed.js";

const cfg = loadTestConfig();
const PORT = cfg.apiPort + 10;
const NOCFG_PORT = cfg.apiPort + 11;
const FAKE = cfg.apiPort + 12;
const KEY = "PesapalPlatformKey123456", SECRET = "PesapalPlatformSecret-98765";
const BASE = `http://localhost:${PORT}/api`;

type Order = { body: any; trackingId: string };
const orders: Order[] = [];
const ipnRegistrations: string[] = [];
const outcomes = new Map<string, { code: number; amount?: number; currency?: string; ref?: string; confirmation?: string }>();
let fake: http.Server;
let counter = 0;
const startFake = () => {
  fake = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const send = (code: number, o: object) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      const body = raw ? JSON.parse(raw) : {};
      const url = new URL(req.url!, "http://x");
      if (url.pathname === "/api/Auth/RequestToken") return body.consumer_key === KEY && body.consumer_secret === SECRET ? send(200, { token: "tok", status: "200" }) : send(200, { error: { message: "invalid" } });
      if (req.headers.authorization !== "Bearer tok") return send(401, {});
      if (url.pathname === "/api/URLSetup/RegisterIPN") { ipnRegistrations.push(body.url); return send(200, { ipn_id: "ipn-1", url: body.url }); }
      if (url.pathname === "/api/Transactions/SubmitOrderRequest") {
        const trackingId = `trk-${++counter}-${Date.now()}`;
        orders.push({ body, trackingId });
        return send(200, { order_tracking_id: trackingId, merchant_reference: body.id, redirect_url: `https://pay.pesapal.test/checkout/${trackingId}`, status: "200" });
      }
      if (url.pathname === "/api/Transactions/GetTransactionStatus") {
        const o = outcomes.get(url.searchParams.get("orderTrackingId") ?? "");
        if (!o) return send(200, { status_code: 0, payment_status_description: "Invalid" });
        return send(200, { status_code: o.code, payment_status_description: o.code === 1 ? "Completed" : "Failed", amount: o.amount, currency: o.currency ?? "KES", merchant_reference: o.ref, confirmation_code: o.confirmation, payment_method: "Visa" });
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
const last = () => orders[orders.length - 1]!;
const subscribe = (t: Tenant, price = 2500, cycle = "monthly") =>
  query(`insert into platform_subscriptions(business_id, plan_name, status, billing_cycle, agreed_price, grace_days) values ($1,'Starter','pending_payment',$2,$3,7)`, [t.businessId, cycle, price]);
const pays = (t: Tenant) => query<any>(`select status, reference, receipt_no, amount::float as amount, method from platform_payments where business_id = $1 order by id`, [t.businessId]);
const subOf = (t: Tenant) => query<any>(`select status from platform_subscriptions where business_id = $1`, [t.businessId]).then((r) => r[0]);
const reqs = (t: Tenant) => query<any>(`select status, result_desc, confirmation_code from platform_pesapal_requests where business_id = $1 order by id`, [t.businessId]);
const ipn = (trackingId: string, ref: string) => fetch(`${BASE}/platform-callbacks/pesapal?OrderTrackingId=${encodeURIComponent(trackingId)}&OrderMerchantReference=${encodeURIComponent(ref)}&OrderNotificationType=IPNCHANGE`);

describe("nexaPOS's own Pesapal for subscription payments", () => {
  let server: RunningServer, bare: RunningServer;
  let owner: Tenant, other: Tenant, worker: Tenant, nosub: Tenant;

  beforeAll(async () => {
    await resetData();
    await startFake();
    const common = { INTEGRATIONS_TEST_PROVIDER_BASE_URL: `http://localhost:${FAKE}`, PUBLIC_API_URL: `http://localhost:${PORT}` };
    server = startServer(PORT, { ...common, PLATFORM_PESAPAL_CONSUMER_KEY: KEY, PLATFORM_PESAPAL_CONSUMER_SECRET: SECRET, PLATFORM_PESAPAL_ENV: "sandbox", PLATFORM_PAY_LIMIT: "200" });
    bare = startServer(NOCFG_PORT, { ...common, PLATFORM_PESAPAL_CONSUMER_KEY: "", PLATFORM_PESAPAL_CONSUMER_SECRET: "" });
    await Promise.all([waitForHealth(`${BASE}/health`, 40_000, server), waitForHealth(`http://localhost:${NOCFG_PORT}/api/health`, 40_000, bare)]);
    owner = await registerTenant("Pesapal Pay Shop");
    other = await registerTenant("Other Pesapal Shop");
    nosub = await registerTenant("No Plan Pesapal Shop");
    worker = await addEmployee(owner, "cashier");
    await subscribe(owner);
    await subscribe(other, 1000);
  }, 120_000);
  afterAll(async () => { await server?.stop(); await bare?.stop(); await new Promise((r) => fake?.close(r)); });

  it("says it is unavailable when the platform has no Pesapal keys, and contacts Pesapal for nothing", async () => {
    const nb = `http://localhost:${NOCFG_PORT}/api`;
    const r = await call("POST", "/billing/pesapal", owner, {}, nb);
    expect(r.status).toBe(503);
    expect(r.body.message).toMatch(/not set up/);
    expect((await call("GET", "/billing", owner, undefined, nb)).body.data.pesapalAvailable).toBe(false);
    expect(orders.length).toBe(0);
  });

  it("is owner-only, needs a subscription, and validates the periods", async () => {
    expect((await call("POST", "/billing/pesapal", worker, {})).status).toBe(403);
    expect((await call("POST", "/billing/pesapal", null, {})).status).toBe(401);
    expect((await call("POST", "/billing/pesapal", nosub, {})).status).toBe(404);
    for (const periods of [0, 13, 1.5, "x"]) expect((await call("POST", "/billing/pesapal", owner, { periods })).status, String(periods)).toBe(400);
    expect(orders.length).toBe(0);
    expect((await call("GET", "/billing", owner)).body.data.pesapalAvailable).toBe(true);
  });

  it("decides the amount on the server and gets a checkout page; creating an order is not paying", async () => {
    const r = await call("POST", "/billing/pesapal", owner, { periods: 2, amount: 1, price: 1 }); // a client-supplied amount is ignored
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data).toMatchObject({ status: "sent", amount: 5000 });
    expect(r.body.data.redirectUrl).toMatch(/^https:\/\/pay\.pesapal\.test\/checkout\//);
    const text = JSON.stringify(r.body);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(KEY);
    expect(last().body).toMatchObject({ currency: "KES", amount: 5000, notification_id: "ipn-1" });
    expect(last().body.id).toMatch(/^NXP-[0-9a-f]{24}$/);
    expect(last().body.callback_url).toContain("/api/platform-callbacks/pesapal/return");
    expect(ipnRegistrations.at(-1)).toBe(`http://localhost:${PORT}/api/platform-callbacks/pesapal`);
    const p = await pays(owner);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ status: "pending", amount: 5000, method: "card", receipt_no: null });
    expect((await subOf(owner)).status).toBe("pending_payment");
  });

  it("ignores notifications for unknown orders, and a notification alone never pays", async () => {
    const before = await pays(owner);
    expect((await ipn("trk-unknown", "NXP-unknown")).status).toBe(200);
    expect((await ipn(last().trackingId, "NXP-wrong-reference")).status).toBe(200); // reference must match the order
    // Pesapal has no completed answer yet, so a notification changes nothing
    expect((await ipn(last().trackingId, last().body.id)).status).toBe(200);
    expect(await pays(owner)).toEqual(before);
    expect((await subOf(owner)).status).toBe("pending_payment");
  });

  it("approves once Pesapal itself says completed for this order, amount and currency, and never twice", async () => {
    const o = last();
    outcomes.set(o.trackingId, { code: 1, amount: 5000, ref: o.body.id, confirmation: "PPCONF123456" });
    expect((await ipn(o.trackingId, o.body.id)).status).toBe(200);
    expect((await ipn(o.trackingId, o.body.id)).status).toBe(200);
    const p = await pays(owner);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ status: "approved", reference: "PPCONF123456" });
    expect(p[0].receipt_no).toBeTruthy();
    expect((await subOf(owner)).status).toBe("active");
    expect((await reqs(owner))[0]).toMatchObject({ status: "paid", confirmation_code: "PPCONF123456" });
  });

  it("the owner's screen can poll the request and sees it paid", async () => {
    const id = (await query<any>(`select public_id::text as id from platform_pesapal_requests where business_id = $1 limit 1`, [owner.businessId]))[0].id;
    const r = await call("GET", `/billing/pesapal/${id}`, owner);
    expect(r.body.data).toMatchObject({ status: "paid", amount: 5000, redirectUrl: null });
    expect((await call("GET", `/billing/pesapal/${id}`, other)).status).toBe(404); // another business cannot read it
    expect((await call("GET", `/billing/pesapal/${id}`, worker)).status).toBe(403);
    expect((await call("GET", "/billing/pesapal/not-an-id", owner)).status).toBe(404);
  });

  it("an amount that differs from what was asked is not credited; it waits for a person", async () => {
    const r = await call("POST", "/billing/pesapal", other, {});
    expect(r.status).toBe(201);
    const o = last();
    outcomes.set(o.trackingId, { code: 1, amount: 10, ref: o.body.id, confirmation: "PPLOW000001" });
    await ipn(o.trackingId, o.body.id);
    expect((await reqs(other))[0]).toMatchObject({ status: "review" });
    expect((await pays(other))[0]).toMatchObject({ status: "pending" });
    expect((await subOf(other)).status).toBe("pending_payment");
  });

  it("a failed payment is rejected and the owner can try again", async () => {
    const r = await call("POST", "/billing/pesapal", other, {});
    expect(r.status).toBe(201);
    const o = last();
    outcomes.set(o.trackingId, { code: 2, ref: o.body.id });
    const id = r.body.data.id;
    const polled = await call("GET", `/billing/pesapal/${id}`, other);
    expect(polled.body.data.status).toBe("failed");
    expect((await pays(other)).map((p: any) => p.status)).toEqual(["pending", "rejected"]);
  });

  it("a confirmation code already used on another payment is not credited twice", async () => {
    const a = await call("POST", "/billing/pesapal", other, {});
    expect(a.status).toBe(201);
    const o = last();
    outcomes.set(o.trackingId, { code: 1, amount: 1000, ref: o.body.id, confirmation: "PPCONF123456" }); // the code the owner already used
    await ipn(o.trackingId, o.body.id);
    const rq = await reqs(other);
    expect(rq.at(-1)).toMatchObject({ status: "review" });
    expect((await subOf(other)).status).toBe("pending_payment");
  });

  it("serves a plain return page that claims nothing", async () => {
    const r = await fetch(`${BASE}/platform-callbacks/pesapal/return?OrderTrackingId=x`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("being confirmed");
  });
});
