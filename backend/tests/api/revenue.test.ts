import { describe, it, expect, beforeAll } from "vitest";
import bcrypt from "bcryptjs";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { api } from "../support/http.js";
import { registerTenant } from "../support/seed.js";
import { encryptSecret, newTotpSecret, stepAt, totpAt } from "../../src/platform/totp.js";
import { monthlyEquivalent } from "../../src/platform/revenue.js";

process.env.JWT_SECRET = loadTestConfig().jwtSecret;
const PW = "Platform-Admin-Pass-1";
const DAY = 86_400_000;
const iso = (days: number) => new Date(Date.now() + days * DAY).toISOString();

describe("revenue numbers (pure)", () => {
  it("monthly price counts as is, annual is divided by 12, one-time is not recurring", () => {
    expect(monthlyEquivalent("monthly", 3000)).toBe(3000);
    expect(monthlyEquivalent("annual", 36000)).toBe(3000);
    expect(monthlyEquivalent("one_time", 60000)).toBe(0);
  });
});

describe("the revenue dashboard", () => {
  let token: string;
  const A = (path: string) => api("GET", `/platform${path}`, { session: { token } as any });
  const names = ["Rev A monthly", "Rev B annual", "Rev C trial", "Rev D licence", "Rev E free", "Rev F grace", "Rev G expired"];
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    await resetData();
    const secret = newTotpSecret();
    await query(`insert into platform_admins(name, email, password_hash, totp_secret_enc) values ('Boss', 'boss@nexa.test', $1, $2)`, [await bcrypt.hash(PW, 4), encryptSecret(secret)]);
    const login = await api("POST", "/platform/login", { body: { email: "boss@nexa.test", password: PW, code: totpAt(secret, stepAt(Date.now())) } });
    token = login.body.data.token;
    const rows: [string, string, number, string, number][] = [
      // name, cycle, agreed price, status, days until the period ends
      [names[0]!, "monthly", 3000, "active", 20],
      [names[1]!, "annual", 36000, "active", 200],
      [names[2]!, "monthly", 3000, "trial", 3],
      [names[3]!, "one_time", 60000, "active", 9999],
      [names[4]!, "monthly", 0, "active", 9999],
      [names[5]!, "monthly", 3000, "active", -3],
      [names[6]!, "monthly", 3000, "active", -30],
    ];
    for (const [name, cycle, price, status, days] of rows) {
      const t = await registerTenant(name);
      ids[name] = t.businessPublicId!;
      await query(`insert into platform_subscriptions(business_id, plan_name, status, billing_cycle, agreed_price, current_period_end) values ($1, 'Plan X', $2, $3, $4, $5)`, [t.businessId, status, cycle, price, iso(days)]);
      if (name === names[0]) {
        const pay = (amount: number, method: string, status: string, daysAgo: number, receipt: string | null) =>
          query(`insert into platform_payments(business_id, business_name, plan_name, amount, method, status, paid_at, receipt_no) values ($1, $2, 'Plan X', $3, $4, $5, $6, $7)`, [t.businessId, name, amount, method, status, iso(-daysAgo), receipt]);
        await pay(3000, "cash", "approved", 1, "RCT-T-1");
        await pay(5000, "mpesa", "approved", 2, "RCT-T-2");
        await pay(2000, "mpesa", "approved", 40, "RCT-T-3");
        await pay(1000, "cash", "refunded", 3, "RCT-T-4");
        await pay(700, "bank", "pending", 0, null);
        await pay(9999, "cash", "approved", 400, "RCT-T-5"); // far outside the default period
        await query(`insert into platform_subscription_events(business_id, event, from_status, to_status) values ($1, 'cancel', 'active', 'cancelled')`, [t.businessId]);
      }
    }
  }, 120_000);

  it("is for platform admins only", async () => {
    expect((await api("GET", "/platform/revenue")).status).toBe(401);
    expect((await api("GET", "/platform/revenue/payments")).status).toBe(401);
  });

  it("MRR counts only working, recurring, paid subscriptions; trials, licences, free and expired ones are left out", async () => {
    const d = (await A("/revenue")).body.data;
    // A monthly 3000 + B annual 36000/12 + F in grace 3000
    expect(d.summary).toMatchObject({ mrr: 9000, arr: 108000, payingCustomers: 3, trialsEndingSoon: 1 });
    expect(d.byStatus).toMatchObject({ active: 4, trial: 1, grace: 1, expired: 1 });
    expect(d.byPlan[0]).toMatchObject({ plan: "Plan X", customers: 3, mrr: 9000 });
  });

  it("totals collected money by method and plan for the period, keeps refunds and pending apart, and ignores other periods", async () => {
    const d = (await A("/revenue")).body.data;
    expect(d.summary).toMatchObject({ collected: 10000, paymentsCount: 3, refunded: 1000, refundedCount: 1, pending: 700, pendingCount: 1 });
    expect(d.byMethod).toEqual([{ name: "mpesa", amount: 7000, count: 2 }, { name: "cash", amount: 3000, count: 1 }]);
    const narrow = (await A(`/revenue?from=${new Date(Date.now() - 5 * DAY).toISOString().slice(0, 10)}&to=${new Date().toISOString().slice(0, 10)}`)).body.data;
    expect(narrow.summary.collected).toBe(8000); // the 40-days-old payment is outside
    expect(d.monthly.reduce((t: number, m: { total: number }) => t + m.total, 0)).toBe(10000); // 12-month chart: the 400-day-old one is outside it too
  });

  it("counts churn from the history and gives an approximate rate", async () => {
    const d = (await A("/revenue")).body.data;
    expect(d.summary.churned).toBe(1);
    expect(d.summary.churnRate).toBe(25); // 1 / (3 paying + 1 churned)
  });

  it("lists renewals due in the next 30 days, soonest first, including ones already in grace", async () => {
    const d = (await A("/revenue")).body.data;
    const list = d.upcoming.map((u: { business: string }) => u.business);
    expect(list).toEqual([names[5], names[2], names[0]]); // grace (3 days overdue), trial ending in 3, active in 20
    expect(list).not.toContain(names[1]); // 200 days away
    expect(list).not.toContain(names[3]); // one-time licence never renews
  });

  it("exports the payments of the period, and refuses bad dates", async () => {
    const rows = (await A("/revenue/payments")).body.data as { receiptNo: string; status: string }[];
    expect(rows.map((r) => r.receiptNo).sort()).toEqual(["RCT-T-1", "RCT-T-2", "RCT-T-3", "RCT-T-4"]); // approved + refunded, not pending, not the old one
    expect((await A("/revenue?from=yesterday")).status).toBe(400);
    expect((await A("/revenue?from=2026-12-01&to=2026-11-01")).status).toBe(400);
    expect((await A("/revenue?from=2000-01-01&to=2026-11-01")).status).toBe(400); // more than 5 years
  });
});
