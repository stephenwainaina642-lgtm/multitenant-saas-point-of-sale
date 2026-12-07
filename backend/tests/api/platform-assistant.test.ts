import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { registerTenant, type Tenant } from "../support/seed.js";

const cfg = loadTestConfig();
process.env.JWT_SECRET = cfg.jwtSecret;
process.env.GEMINI_API_KEY = "test-key";
delete process.env.ANTHROPIC_API_KEY;

type Part = { text?: string; functionCall?: { name: string; args: Record<string, unknown> } };
let script: Part[][] = [];
let modelCalls = 0;
const realFetch = globalThis.fetch;
const fake = vi.fn(async (url: any, init?: any) => {
  if (!String(url).includes("generativelanguage.googleapis.com")) return realFetch(url, init);
  modelCalls++;
  const parts = script.shift() ?? [{ text: "Sorry." }];
  return new Response(JSON.stringify({ candidates: [{ content: { parts } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
});

describe("NexaLink platform assistant (pretend AI)", () => {
  let shop: Tenant, pub = "", adminId = 0n;
  let converse: typeof import("../../src/platform/platform-agent.js").platformConverse;
  const ctx = () => ({ adminId, adminName: "Boss", lang: "en" as const });
  const state = async () => (await query<any>(`select is_active, approval_status from businesses where id = $1`, [shop.businessId]))[0];
  const audit = async () => Number((await query<any>(`select count(*)::int n from platform_audit_logs where business_id = $1`, [shop.businessId]))[0].n);

  beforeAll(async () => {
    await resetData();
    vi.stubGlobal("fetch", fake);
    process.env.DATABASE_URL = cfg.databaseUrl;
    ({ platformConverse: converse } = await import("../../src/platform/platform-agent.js"));
    const { createPlatformAdmin } = await import("../../src/platform/platform.service.js");
    await createPlatformAdmin("Boss", "boss@nexa.test", "Platform-Admin-Pass-1");
    adminId = BigInt((await query<any>(`select id from platform_admins where email = 'boss@nexa.test'`))[0].id);
    shop = await registerTenant("Mama Njeri Shop");
    pub = (await query<any>(`select public_id::text p from businesses where id = $1`, [shop.businessId]))[0].p;
  }, 60_000);
  afterAll(() => { vi.unstubAllGlobals(); });

  it("answers from a read tool", async () => {
    script = [[{ functionCall: { name: "platform_overview", args: { query: "njeri" } } }], [{ text: "One business matches." }]];
    const r = await converse(ctx(), "how is Mama Njeri doing");
    expect(r.speech).toBe("One business matches.");
  });

  it("nothing changes until a plain yes; yes runs without asking the model and is audited", async () => {
    const before = await audit();
    script = [[{ functionCall: { name: "propose_reactivate_business", args: { businessId: pub, reason: "test" } } }]];
    // already active: the yes will fail with a clear message and change nothing
    let r = await converse(ctx(), "reactivate mama njeri");
    expect(r.pending).toMatch(/Reactivate Mama Njeri Shop/);
    expect(await audit()).toBe(before);
    const calls = modelCalls;
    r = await converse(ctx(), "yes");
    expect(modelCalls).toBe(calls);
    expect(r.speech).toMatch(/could not/i);
  });

  it("risky actions need the word confirm, a bare yes is refused", async () => {
    script = [[{ functionCall: { name: "propose_suspend_business", args: { businessId: pub, reason: "unpaid" } } }]];
    let r = await converse(ctx(), "suspend mama njeri");
    expect(r.strict).toBe(true);
    r = await converse(ctx(), "yes");
    expect(r.speech).toMatch(/Say confirm/);
    expect((await state()).is_active).toBe(true);
    r = await converse(ctx(), "confirm");
    expect(r.speech).toBe("Suspended Mama Njeri Shop.");
    expect((await state()).is_active).toBe(false);
    expect(await audit()).toBeGreaterThan(0);
    const [a] = await query<any>(`select reason from platform_audit_logs where business_id = $1 order by id desc limit 1`, [shop.businessId]);
    expect(a.reason).toMatch(/unpaid \(via NexaLink assistant\)/);
  });

  it("no cancels and other words drop the proposal", async () => {
    script = [[{ functionCall: { name: "propose_reactivate_business", args: { businessId: pub, reason: "paid up" } } }]];
    await converse(ctx(), "reactivate it");
    expect((await converse(ctx(), "no")).speech).toMatch(/Cancelled/);
    script = [[{ functionCall: { name: "propose_reactivate_business", args: { businessId: pub, reason: "paid up" } } }], [{ text: "Fine." }]];
    await converse(ctx(), "reactivate it");
    await converse(ctx(), "what about tickets");
    script = [[{ text: "Nothing pending." }]];
    await converse(ctx(), "yes");
    expect((await state()).is_active).toBe(false);
  });

  it("a made-up business id or module is refused, not proposed", async () => {
    script = [[{ functionCall: { name: "propose_approve_business", args: { businessId: "00000000-0000-0000-0000-000000000000", reason: "x" } } }], [{ text: "Not found." }]];
    const r = await converse(ctx(), "approve ghost");
    expect(r.pending).toBeUndefined();
    script = [[{ functionCall: { name: "propose_set_modules", args: { businessId: pub, modules: ["warp-drive"], reason: "x" } } }], [{ text: "Invalid." }]];
    expect((await converse(ctx(), "give warp drive")).pending).toBeUndefined();
  });
});
