import { describe, it, expect, beforeAll, afterAll } from "vitest";
import bcrypt from "bcryptjs";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { startServer, waitForHealth, type RunningServer } from "../support/server.js";
import { encryptSecret, newTotpSecret, stepAt, totpAt } from "../../src/platform/totp.js";

process.env.JWT_SECRET = loadTestConfig().jwtSecret;
const cfg = loadTestConfig();
const PORT = cfg.apiPort + 12;
const BASE = `http://localhost:${PORT}/api`;
const PW = "Platform-Admin-Pass-1";
const H = { "Content-Type": "application/json", "X-Requested-With": "nexapos", Origin: "http://localhost:5173", "X-Auth-Mode": "bearer" };

async function call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const res = await fetch(`${BASE}${path}`, { method, headers: { ...H, ...extra }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as any };
}

describe("invitation links that carry the plan, price and start terms", () => {
  let server: RunningServer;
  let admin: Record<string, string>;
  let plans: Record<string, string> = {};
  const signup = (email: string, token: string, pin: string, extra: object = {}) =>
    call("POST", "/auth/register", { name: "Client Owner", email, password: "Client-Password-1", businessName: "Offer Shop", inviteToken: token, invitePin: pin, ...extra });
  const invite = async (email: string, body: object = {}) => call("POST", "/platform/invites", { email, ...body }, admin);
  const subOf = async (bizId: string) => (await call("GET", `/platform/businesses/${bizId}/subscription`, undefined, admin)).body.data;

  beforeAll(async () => {
    await resetData();
    const secret = newTotpSecret();
    await query(`insert into platform_admins(name, email, password_hash, totp_secret_enc) values ('Boss', 'boss@nexa.test', $1, $2)`, [await bcrypt.hash(PW, 4), encryptSecret(secret)]);
    server = startServer(PORT, { OPEN_REGISTRATION: "0" });
    await waitForHealth(`${BASE}/health`, 30_000, server);
    const login = await call("POST", "/platform/login", { email: "boss@nexa.test", password: PW, code: totpAt(secret, stepAt(Date.now())) });
    expect(login.status, JSON.stringify(login.body)).toBe(200);
    admin = { Authorization: `Bearer ${login.body.data.token}` };
    const mk = async (name: string, extra: object) => (await call("POST", "/platform/plans", { name, ...extra }, admin)).body.data.id as string;
    plans.paid = await mk("Offer Paid", { monthlyPrice: 4000, annualPrice: 40000, trialDays: 14, maxBranches: 1, maxEmployees: 5, modules: ["purchasing"] });
    plans.local = await mk("Offer Local", { oneTimePrice: 60000, maxEmployees: 3 });
  }, 90_000);
  afterAll(async () => { await server?.stop(); });

  it("refuses a bad offer: unknown plan, missing start mode, a plan with no price for that cycle", async () => {
    expect((await invite("a1@example.com", { planId: "nope", startMode: "trial" })).status).toBe(400);
    expect((await invite("a2@example.com", { planId: plans.paid })).status).toBe(400);
    expect((await invite("a3@example.com", { planId: plans.local, startMode: "pending", billingCycle: "monthly" })).status).toBe(400);
    expect((await invite("a4@example.com", { planId: plans.local, startMode: "trial", billingCycle: "one_time" })).status).toBe(400); // no trial on that plan
  });

  it("a pending-payment offer: the new business starts restricted at the price on the link, with the plan's limits and features", async () => {
    const inv = (await invite("pend@example.com", { planId: plans.paid, billingCycle: "annual", startMode: "pending" })).body.data;
    const info = await call("GET", `/auth/invite/${inv.token}`);
    expect(info.body.data.offer).toMatchObject({ plan: "Offer Paid", billingCycle: "annual", startMode: "pending", agreedPrice: 40000 });
    const r = await signup("pend@example.com", inv.token, inv.pin);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const biz = r.body.data.businesses[0].id as string;
    const s = await subOf(biz);
    expect(s.subscription).toMatchObject({ planName: "Offer Paid", status: "pending_payment", billingCycle: "annual", agreedPrice: 40000, maxEmployees: 5, maxBranches: 1, restricted: true });
    const auth = { Authorization: `Bearer ${r.body.data.token}`, "X-Business-ID": biz };
    const ctx = (await call("POST", "/business-context/select", { businessId: biz }, auth)).body.data;
    expect(ctx.modules).toEqual(expect.arrayContaining(["purchasing"]));
    // history says where it came from
    expect(s.history.some((h: any) => h.event === "started_pending")).toBe(true);
  });

  it("a trial offer sets the end date; an edited price on the link is kept even if the plan price changes later", async () => {
    const inv = (await invite("trial@example.com", { planId: plans.paid, billingCycle: "monthly", startMode: "trial", agreedPrice: 3000, trialDays: 30 })).body.data;
    await call("PUT", `/platform/plans/${plans.paid}`, { monthlyPrice: 9999 }, admin);
    const r = await signup("trial@example.com", inv.token, inv.pin);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const s = (await subOf(r.body.data.businesses[0].id)).subscription;
    expect(s).toMatchObject({ status: "trial", agreedPrice: 3000, restricted: false });
    const days = Math.round((new Date(s.currentPeriodEnd).getTime() - Date.now()) / 86_400_000);
    expect(days).toBe(30);
    await call("PUT", `/platform/plans/${plans.paid}`, { monthlyPrice: 4000 }, admin);
  });

  it("a complimentary offer is free and active; an invitation without an offer still creates no subscription", async () => {
    const free = (await invite("free@example.com", { planId: plans.local, billingCycle: "one_time", startMode: "complimentary" })).body.data;
    const r = await signup("free@example.com", free.token, free.pin);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await subOf(r.body.data.businesses[0].id)).subscription).toMatchObject({ status: "active", agreedPrice: 0, restricted: false });
    const plain = (await invite("plain@example.com")).body.data;
    expect((await call("GET", `/auth/invite/${plain.token}`)).body.data.offer).toBeNull();
    const r2 = await signup("plain@example.com", plain.token, plain.pin);
    expect(r2.status).toBe(201);
    expect((await subOf(r2.body.data.businesses[0].id)).legacy).toBe(true);
  });

  it("if the plan is switched off before sign-up, sign-up stops, nothing is created, and the link stays usable", async () => {
    const mk = (await call("POST", "/platform/plans", { name: "Short lived", monthlyPrice: 1000, trialDays: 7 }, admin)).body.data.id as string;
    const inv = (await invite("gone@example.com", { planId: mk, startMode: "trial" })).body.data;
    expect((await call("POST", `/platform/plans/${mk}/archive`, {}, admin)).status).toBe(200);
    const r = await signup("gone@example.com", inv.token, inv.pin);
    expect(r.status).toBe(409);
    expect(await query(`select 1 from users where email = 'gone@example.com'`)).toHaveLength(0);
    expect(await query(`select 1 from business_invites where id = $1 and used_at is null`, [inv.id])).toHaveLength(1);
    // the plan cannot be deleted while an invitation points at it
    expect((await call("DELETE", `/platform/plans/${mk}`, undefined, admin)).status).toBe(409);
  });

  it("the invitation list shows the offer", async () => {
    const listed = (await call("GET", "/platform/invites", undefined, admin)).body.data as any[];
    const row = listed.find((i) => i.email === "pend@example.com");
    expect(row.offer).toMatchObject({ plan: "Offer Paid", startMode: "pending", agreedPrice: 40000 });
  });
});
