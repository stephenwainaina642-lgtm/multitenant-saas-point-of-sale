import { describe, it, expect, beforeAll } from "vitest";
import bcrypt from "bcryptjs";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { api, get, post } from "../support/http.js";
import { addEmployee, registerTenant } from "../support/seed.js";
import { encryptSecret, newTotpSecret, stepAt, totpAt } from "../../src/platform/totp.js";
import { purgeBusiness } from "../../src/platform/purge-business.js";

const cfg = loadTestConfig();
process.env.JWT_SECRET = cfg.jwtSecret;
const PW = "Platform-Admin-Pass-1";

describe("support tickets, service jobs and integration health", () => {
  let token: string;
  let shop: Awaited<ReturnType<typeof registerTenant>>;
  let other: Awaited<ReturnType<typeof registerTenant>>;
  let cashier: Awaited<ReturnType<typeof addEmployee>>;
  const A = (method: string, path: string, body?: unknown) => api(method, `/platform${path}`, { session: { token } as any, ...(body !== undefined ? { body } : {}) });
  let ticketId: string;

  beforeAll(async () => {
    await resetData();
    const secret = newTotpSecret();
    await query(`insert into platform_admins(name, email, password_hash, totp_secret_enc) values ('Boss', 'boss@nexa.test', $1, $2)`, [await bcrypt.hash(PW, 4), encryptSecret(secret)]);
    shop = await registerTenant("Help Shop");
    other = await registerTenant("Other Help Shop");
    cashier = await addEmployee(shop, "cashier");
    const login = await api("POST", "/platform/login", { body: { email: "boss@nexa.test", password: PW, code: totpAt(secret, stepAt(Date.now())) } });
    token = login.body.data.token;
  }, 90_000);

  it("only the owner can open tickets; staff and strangers cannot; bad input is refused", async () => {
    expect((await get("/support/tickets", cashier)).status).toBe(403);
    expect((await get("/support/tickets")).status).toBe(401);
    expect((await post("/support/tickets", shop, { subject: "x", message: "hi" })).status).toBe(400); // subject too short
    expect((await post("/support/tickets", shop, { subject: "Printer problem", message: "   " })).status).toBe(400);
    expect((await post("/support/tickets", shop, { subject: "Printer problem", message: "Does not print", category: "nonsense" })).status).toBe(400);
    const r = await post("/support/tickets", shop, { subject: "Printer problem", message: "The receipt printer does not print", category: "technical" });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    ticketId = r.body.data.id;
  });

  it("a business cannot see or answer another business's ticket", async () => {
    expect((await get(`/support/tickets/${ticketId}`, other)).status).toBe(404);
    expect((await post(`/support/tickets/${ticketId}/reply`, other, { message: "hello" })).status).toBe(404);
    expect((await post(`/support/tickets/${ticketId}/close`, other, {})).status).toBe(404);
    expect((await get("/support/tickets", other)).body.data.tickets).toEqual([]);
  });

  it("the platform answers; the owner sees it as unread once, then it clears; a customer reply reopens the request", async () => {
    expect((await api("GET", "/platform/tickets")).status).toBe(401);
    const list = (await A("GET", "/tickets?status=active")).body.data;
    expect(list.tickets).toHaveLength(1);
    expect(list.tickets[0]).toMatchObject({ business: "Help Shop", status: "open" });
    const reply = await A("POST", `/tickets/${ticketId}/reply`, { message: "Please restart the printer and try again." });
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body.data.status).toBe("waiting_customer");
    expect((await get("/support/tickets", shop)).body.data.unread).toBe(1);
    const opened = (await get(`/support/tickets/${ticketId}`, shop)).body.data;
    expect(opened.messages.map((m: any) => m.from)).toEqual(["customer", "platform"]);
    expect((await get("/support/tickets", shop)).body.data.unread).toBe(0);
    const back = await post(`/support/tickets/${ticketId}/reply`, shop, { message: "Still not working" });
    expect(back.body.data.status).toBe("open");
    expect(back.body.data.messages).toHaveLength(3);
    expect((await A("POST", `/tickets/${ticketId}/reply`, { message: "ok", status: "bogus" })).status).toBe(400);
    expect((await A("PUT", `/tickets/${ticketId}`, { priority: "high", status: "in_progress" })).body.data).toMatchObject({ priority: "high", status: "in_progress" });
    expect((await A("PUT", `/tickets/${ticketId}`, {})).status).toBe(400);
    const audit = (await A("GET", "/audit")).body.data;
    expect(JSON.stringify(audit)).toContain("ticket.reply");
  });

  it("a restricted (suspended) business can still ask for help and pay, but not change its data", async () => {
    await query(`insert into platform_subscriptions(business_id, plan_name, status, billing_cycle, agreed_price, current_period_end) values ($1, 'Plan X', 'suspended', 'monthly', 1000, now() + interval '10 days')`, [shop.businessId]);
    expect((await post("/products", shop, { name: "Blocked", costPrice: 1, sellingPrice: 2, stockQuantity: 1 })).status).toBe(402);
    expect((await post("/support/tickets", shop, { subject: "Why am I suspended?", message: "Please help" })).status).toBe(201);
    expect((await post(`/support/tickets/${ticketId}/close`, shop, {})).body.data.status).toBe("closed");
  });

  it("limits how many tickets a business can open in an hour", async () => {
    const results: number[] = [];
    for (let i = 0; i < 10; i++) results.push((await post("/support/tickets", other, { subject: `Question number ${i}`, message: "Hello there" })).status);
    expect(results.slice(0, 10).filter((s) => s === 201).length).toBe(10);
    expect((await post("/support/tickets", other, { subject: "One too many", message: "Hello" })).status).toBe(429);
  });

  it("tracks installation and training jobs, with checks on the state changes", async () => {
    expect((await A("POST", "/service-jobs", { kind: "installation" })).status).toBe(400); // no business
    expect((await A("POST", "/service-jobs", { businessName: "Walk-in Client", kind: "teleport" })).status).toBe(400);
    expect((await A("POST", "/service-jobs", { businessName: "Walk-in Client", kind: "training", fee: -5 })).status).toBe(400);
    const prospect = await A("POST", "/service-jobs", { businessName: "Walk-in Client", kind: "training", fee: 3000, assignedTo: "Stephen" });
    expect(prospect.status, JSON.stringify(prospect.body)).toBe(201);
    expect(prospect.body.data).toMatchObject({ status: "requested", fee: 3000, businessId: null });
    const mine = await A("POST", "/service-jobs", { businessId: shop.businessPublicId, kind: "installation", fee: 7500, scheduledFor: new Date(Date.now() + 3 * 86_400_000).toISOString() });
    expect(mine.body.data).toMatchObject({ status: "scheduled", businessName: "Help Shop", businessId: shop.businessPublicId });
    const id = mine.body.data.id as string;
    expect((await A("PUT", `/service-jobs/${prospect.body.data.id}`, { status: "scheduled" })).status).toBe(400); // needs a date
    const done = await A("PUT", `/service-jobs/${id}`, { status: "done", notes: "Installed on 2 terminals" });
    expect(done.body.data.status).toBe("done");
    expect(done.body.data.completedAt).toBeTruthy();
    expect((await A("PUT", `/service-jobs/${id}`, { status: "scheduled" })).status).toBe(409); // finished work is not reopened
    expect((await A("GET", "/service-jobs?status=open")).body.data.map((j: any) => j.businessName)).toEqual(["Walk-in Client"]);
  });

  it("shows integration health without exposing any settings or secrets", async () => {
    await query(`insert into integration_connections(business_id, provider, environment, is_enabled, config) values ($1, 'mpesa', 'sandbox', true, '{"consumerKey":"SHOULD-NOT-LEAK"}')`, [shop.businessId]);
    const rows = (await A("GET", "/integration-health")).body.data;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ business: "Help Shop", provider: "mpesa", enabled: true, test: "never", attention: true });
    expect(JSON.stringify(rows)).not.toContain("SHOULD-NOT-LEAK");
    expect((await api("GET", "/platform/integration-health")).status).toBe(401);
  });

  it("erasing a business removes its tickets but keeps the platform's service-job record", async () => {
    const before = await query<{ n: number }>(`select count(*)::int as n from platform_tickets where business_id = $1`, [shop.businessId]);
    expect(before[0]!.n).toBeGreaterThan(0);
    await purgeBusiness(BigInt(shop.businessId), cfg.databaseUrl);
    expect((await query<{ n: number }>(`select count(*)::int as n from platform_tickets where business_id = $1`, [shop.businessId]))[0]!.n).toBe(0);
    expect((await query<{ n: number }>(`select count(*)::int as n from platform_service_jobs where business_name = 'Help Shop'`))[0]!.n).toBe(1);
  });
});
