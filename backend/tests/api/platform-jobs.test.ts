import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { startServer, waitForHealth, type RunningServer } from "../support/server.js";
import { registerTenant, type Tenant } from "../support/seed.js";
import { dueReminder, renderTemplate, DEFAULT_TEMPLATES, REMINDER_KINDS } from "../../src/lib/reminders.js";
import type { Mail } from "../../src/lib/mailer.js";

const cfg = loadTestConfig();
// These tests call the job code in-process. Point its database client at the guarded TEST database
// (loadTestConfig refuses anything not named *_test) before the client is created, then load the code.
// The URL is only set while the client loads, because the suite's guard rejects a DATABASE_URL naming this database.
const prevUrl = process.env.DATABASE_URL;
process.env.DATABASE_URL = cfg.databaseUrl;
const jobs = await import("../../src/platform/jobs.js");
if (prevUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevUrl;
const { applyTransitions, runJobs, saveTemplate, sendReminders } = jobs;
const DAY = 86_400_000;
const now = new Date("2026-06-15T09:00:00Z");
const at = (days: number) => new Date(now.getTime() + days * DAY);
const sub = (end: Date | null, over: Partial<{ graceDays: number; status: string }> = {}) => ({ currentPeriodEnd: end, graceDays: 7, status: "active", ...over });

describe("which reminder is due (pure)", () => {
  it("follows the 14 / 7 / 3 / 1 day countdown", () => {
    expect(dueReminder(sub(at(30)), now)).toBeNull();
    expect(dueReminder(sub(at(14)), now)).toBe("renewal_14d");
    expect(dueReminder(sub(at(10)), now)).toBe("renewal_14d");
    expect(dueReminder(sub(at(7)), now)).toBe("renewal_7d");
    expect(dueReminder(sub(at(4)), now)).toBe("renewal_7d");
    expect(dueReminder(sub(at(3)), now)).toBe("renewal_3d");
    expect(dueReminder(sub(at(2)), now)).toBe("renewal_3d");
    expect(dueReminder(sub(at(1)), now)).toBe("renewal_1d");
    expect(dueReminder(sub(new Date(now.getTime() + 3 * 3600_000)), now)).toBe("renewal_1d");
  });
  it("covers the due date, overdue days and the last day of grace, and then stops", () => {
    expect(dueReminder(sub(at(-0.2)), now)).toBe("renewal_due");
    expect(dueReminder(sub(at(-1.5)), now)).toBe("overdue_1d");
    expect(dueReminder(sub(at(-3.5)), now)).toBe("overdue_3d");
    expect(dueReminder(sub(at(-6.5)), now)).toBe("before_suspension"); // 7 days grace, 0.5 left
    expect(dueReminder(sub(at(-8)), now)).toBeNull(); // already restricted
    expect(dueReminder(sub(at(-2), { graceDays: 0 }), now)).toBeNull();
  });
  it("after downtime, only the latest relevant reminder applies, never a burst", () => {
    expect(dueReminder(sub(at(-5), { graceDays: 30 }), now)).toBe("overdue_3d");
  });
  it("says nothing for suspended, cancelled, expired, waiting, or no end date", () => {
    for (const status of ["suspended", "cancelled", "expired", "pending_payment"]) expect(dueReminder(sub(at(2), { status }), now), status).toBeNull();
    expect(dueReminder(sub(null), now)).toBeNull();
  });
  it("renders templates, leaving unknown placeholders alone", () => {
    expect(renderTemplate("Hi {customer}, {nope} {amount}", { customer: "Wanjiku", amount: "KSh 100" })).toBe("Hi Wanjiku, {nope} KSh 100");
    for (const k of REMINDER_KINDS) expect(DEFAULT_TEMPLATES[k].body).toContain("{link}");
  });
});

describe("scheduled jobs against the database", () => {
  let t: Tenant;
  const mails: Mail[] = [];
  const send = async (m: Mail) => { mails.push(m); };
  const deps = { send, appUrl: "https://app.example.test" };
  const subscribe = (tn: Tenant, end: Date | null, o: { status?: string; price?: number; grace?: number } = {}) =>
    query(`insert into platform_subscriptions(business_id, plan_name, status, billing_cycle, agreed_price, grace_days, current_period_end) values ($1,'Starter',$2,'monthly',$3,$4,$5)
           on conflict (business_id) do update set status = excluded.status, agreed_price = excluded.agreed_price, grace_days = excluded.grace_days, current_period_end = excluded.current_period_end`,
      [tn.businessId, o.status ?? "active", o.price ?? 2500, o.grace ?? 7, end]);
  const reminders = (tn: Tenant) => query<any>(`select kind, status, attempts, error from platform_reminders where business_id = $1 order by id`, [tn.businessId]);
  const stored = (tn: Tenant) => query<any>(`select status from platform_subscriptions where business_id = $1`, [tn.businessId]).then((r) => r[0].status);
  const fresh = async (name: string) => { const x = await registerTenant(name); mails.length = 0; return x; };

  beforeAll(async () => { await resetData(); }, 60_000);

  it("sends the due reminder once, with the right details, and never again for the same renewal", async () => {
    t = await fresh("Reminder Shop");
    await subscribe(t, new Date(Date.now() + 2 * DAY));
    const r1 = await sendReminders(deps);
    expect(r1).toMatchObject({ considered: 1, sent: 1, failed: 0 });
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toBe("Your nexaPOS subscription renews in 3 days");
    expect(mails[0]!.text).toContain("Reminder Shop");
    expect(mails[0]!.text).toContain("KSh 2,500");
    expect(mails[0]!.text).toContain("Starter");
    expect(mails[0]!.text).toContain("https://app.example.test");
    expect(mails[0]!.text).not.toMatch(/\{[a-z_]+\}/); // nothing left unfilled
    const owner = await query<{ email: string }>(`select u.email from users u join businesses b on b.owner_user_id = u.id where b.id = $1`, [t.businessId]);
    expect(mails[0]!.to).toBe(owner[0]!.email);
    for (let i = 0; i < 3; i++) await sendReminders(deps);
    expect(mails).toHaveLength(1);
    expect(await reminders(t)).toEqual([{ kind: "renewal_3d", status: "sent", attempts: 1, error: null }]);
  });

  it("two overlapping passes still send once", async () => {
    t = await fresh("Race Shop");
    await subscribe(t, new Date(Date.now() + 5 * DAY));
    await Promise.all([sendReminders(deps), sendReminders(deps), sendReminders(deps)]);
    expect(mails.filter((m) => m.text.includes("Race Shop"))).toHaveLength(1);
  });

  it("retries a failed send up to 3 times in total, then stops", async () => {
    t = await fresh("Flaky Shop");
    await subscribe(t, new Date(Date.now() + 1 * DAY));
    let tries = 0;
    const flaky = { send: async () => { tries++; throw new Error("SMTP down"); }, appUrl: null };
    for (let i = 0; i < 5; i++) await sendReminders(flaky);
    expect(tries).toBe(3);
    expect(await reminders(t)).toEqual([{ kind: "renewal_1d", status: "failed", attempts: 3, error: "SMTP down" }]);
    t = await fresh("Recovering Shop");
    await subscribe(t, new Date(Date.now() + 1 * DAY));
    let n = 0;
    const heals = { send: async (m: Mail) => { if (++n < 2) throw new Error("blip"); mails.push(m); }, appUrl: null };
    await sendReminders(heals);
    await sendReminders(heals);
    await sendReminders(heals);
    expect(mails).toHaveLength(1);
    expect((await reminders(t))[0]).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("does not touch businesses with nothing to remind: suspended, unpaid, free, hidden, or no end date", async () => {
    const a = await fresh("Suspended Shop"); await subscribe(a, new Date(Date.now() + 2 * DAY), { status: "suspended" });
    const b = await registerTenant("Unpaid Shop"); await subscribe(b, null, { status: "pending_payment" });
    const c = await registerTenant("Free Shop"); await subscribe(c, new Date(Date.now() + 2 * DAY), { price: 0 });
    const d = await registerTenant("Hidden Shop"); await subscribe(d, new Date(Date.now() + 2 * DAY)); await query(`update businesses set deleted_at = now() where id = $1`, [d.businessId]);
    const e = await registerTenant("Legacy Shop"); void e;
    mails.length = 0;
    expect((await sendReminders(deps)).sent).toBe(0);
    expect(mails).toHaveLength(0);
  });

  it("with e-mail not set up it sends nothing and leaves no record, so the reminder still goes out once e-mail works", async () => {
    t = await fresh("Later Shop");
    await subscribe(t, new Date(Date.now() + 2 * DAY));
    const r = await sendReminders({ send: null, appUrl: null });
    expect(r.skippedNoEmail).toBeGreaterThanOrEqual(1);
    expect(await reminders(t)).toEqual([]);
    await sendReminders(deps);
    expect(mails.filter((m) => m.text.includes("Later Shop"))).toHaveLength(1);
  });

  it("moves ended subscriptions to grace and then expired, once, with history; leaves healthy ones alone", async () => {
    const g = await registerTenant("Grace Shop"); await subscribe(g, new Date(Date.now() - 2 * DAY));
    const x = await registerTenant("Expired Shop"); await subscribe(x, new Date(Date.now() - 10 * DAY));
    const ok = await registerTenant("Fine Shop"); await subscribe(ok, new Date(Date.now() + 10 * DAY));
    const c = await registerTenant("Cancelled Shop"); await subscribe(c, new Date(Date.now() - 1 * DAY), { status: "cancelled" });
    const r = await applyTransitions();
    expect(r.grace).toBeGreaterThanOrEqual(1);
    expect(await stored(g)).toBe("grace");
    expect(await stored(x)).toBe("expired");
    expect(await stored(ok)).toBe("active");
    expect(await stored(c)).toBe("expired"); // a cancellation has no grace
    const again = await applyTransitions();
    expect(again).toEqual({ grace: 0, expired: 0 });
    const ev = await query<{ n: number }>(`select count(*)::int as n from platform_subscription_events where business_id = $1 and event in ('auto_grace','auto_expired')`, [g.businessId]);
    expect(ev[0]!.n).toBe(1);
    // a paid-up renewal after the move is untouched by the next pass
    await query(`update platform_subscriptions set status = 'active', current_period_end = now() + interval '30 days' where business_id = $1`, [x.businessId]);
    await applyTransitions();
    expect(await stored(x)).toBe("active");
  });

  it("uses an edited template, and can go back to the original; bad edits are refused", async () => {
    t = await fresh("Template Shop");
    await subscribe(t, new Date(Date.now() + 2 * DAY));
    await query(`insert into platform_admins(name, email, password_hash, totp_secret_enc) values ('T','t@t.test','x','x') on conflict do nothing`);
    const admin = BigInt((await query<{ id: string }>(`select id from platform_admins limit 1`))[0]!.id);
    expect((await saveTemplate(admin, "renewal_3d", { subject: "Habari {customer}", body: "Your {package} ends {date}. Pay: {link}" })).customised).toBe(true);
    await sendReminders(deps);
    const m = mails.find((x) => x.text.includes("Pay:"))!;
    expect(m.subject).toMatch(/^Habari /);
    await expect(saveTemplate(admin, "renewal_3d", { subject: "x", body: "short" })).rejects.toThrow();
    await expect(saveTemplate(admin, "nonsense", { subject: "Hello there", body: "A long enough body" })).rejects.toThrow();
    expect((await saveTemplate(admin, "renewal_3d", { reset: true })).customised).toBe(false);
    await query(`delete from platform_message_templates`);
  });

  it("a full run records itself, and a second run at the same moment is refused", async () => {
    await fresh("Run Shop");
    const run = await runJobs("manual", deps);
    expect(run.status).toBe("ok");
    expect(run.summary).toMatchObject({ transitions: expect.any(Object), reminders: expect.any(Object) });
    // while a run is in progress, every other attempt is refused
    const [open] = await query<{ id: string }>(`insert into platform_job_runs(trigger, status) values ('schedule','running') returning id`);
    const refused = await Promise.allSettled([runJobs("manual", deps), runJobs("manual", deps), runJobs("manual", deps)]);
    expect(refused.every((r) => r.status === "rejected")).toBe(true);
    await expect(query(`insert into platform_job_runs(trigger, status) values ('manual','running')`)).rejects.toThrow();
    await query(`update platform_job_runs set status = 'ok', finished_at = now() where id = ${open!.id}`);
    // started together on an idle system, never two at once
    const together = await Promise.allSettled([runJobs("manual", deps), runJobs("manual", deps), runJobs("manual", deps)]);
    expect(together.some((r) => r.status === "fulfilled")).toBe(true);
    // a crashed run does not block forever
    await query(`insert into platform_job_runs(trigger, status, started_at) values ('schedule','running', now() - interval '30 minutes')`);
    expect((await runJobs("schedule", deps)).status).toBe("ok");
    const stale = await query<{ n: number }>(`select count(*)::int as n from platform_job_runs where status = 'running'`);
    expect(stale[0]!.n).toBe(0);
  });
});

describe("the scheduler endpoint", () => {
  const PORT = cfg.apiPort + 10;
  const NO = cfg.apiPort + 11;
  const TOKEN = "jobs-token-for-tests-0123456789abcdef";
  let on: RunningServer, off: RunningServer;
  beforeAll(async () => {
    on = startServer(PORT, { JOBS_TOKEN: TOKEN });
    off = startServer(NO, { JOBS_TOKEN: "" });
    await Promise.all([waitForHealth(`http://localhost:${PORT}/api/health`, 40_000, on), waitForHealth(`http://localhost:${NO}/api/health`, 40_000, off)]);
  }, 90_000);
  afterAll(async () => { await on?.stop(); await off?.stop(); });
  const run = (port: number, auth?: string) => fetch(`http://localhost:${port}/api/platform-jobs/run`, { method: "POST", headers: auth ? { Authorization: auth } : {} });

  it("does not exist without a token configured", async () => { expect((await run(NO, `Bearer ${TOKEN}`)).status).toBe(404); });
  it("refuses a missing or wrong token and runs with the right one", async () => {
    expect((await run(PORT)).status).toBe(401);
    expect((await run(PORT, "Bearer wrong")).status).toBe(401);
    expect((await run(PORT, TOKEN.slice(0, -1))).status).toBe(401);
    const ok = await run(PORT, `Bearer ${TOKEN}`);
    expect(ok.status).toBe(200);
    const body: any = await ok.json();
    expect(body.data.status).toBe("ok");
    expect(JSON.stringify(body)).not.toContain(TOKEN);
  });
});
