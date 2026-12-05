import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { post } from "../support/http.js";
import { registerTenant, type Tenant } from "../support/seed.js";

const cfg = loadTestConfig();
process.env.JWT_SECRET = cfg.jwtSecret;
process.env.GEMINI_API_KEY = "test-key";
delete process.env.ANTHROPIC_API_KEY;

// A pretend AI: each call to the model takes the next scripted reply.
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

describe("conversational assistant (pretend AI)", () => {
  let t: Tenant, unga = "", sugar = "", fromBranch = "", toBranch = "";
  let converse: typeof import("../../src/assistant/agent.js").converse;
  const ctx = (over: Record<string, unknown> = {}, id = "k1") => ({ businessId: BigInt(t.businessId), userId: BigInt(t.userId), keyId: id, canAct: true, perms: new Set(["sales.create", "inventory.adjust", "stock.transfer", "reports.view"]), branchId: null, canSeeAllBranches: true, ...over });
  const stock = async (id: string) => Number((await query<any>(`select stock_quantity::float as q from products where public_id = $1::uuid`, [id]))[0].q);
  const salesCount = async () => Number((await query<any>(`select count(*)::int as n from sales where business_id = $1`, [t.businessId]))[0].n);

  beforeAll(async () => {
    await resetData();
    vi.stubGlobal("fetch", fake);
    process.env.DATABASE_URL = cfg.databaseUrl; // after resetData, which refuses to run when this already points at the test database
    ({ converse } = await import("../../src/assistant/agent.js"));
    t = await registerTenant("Chat Shop");
    unga = (await post("/products", t, { name: "Unga", sellingPrice: 200, costPrice: 150, stockQuantity: 10 })).body.data.id;
    sugar = (await post("/products", t, { name: "Sugar", sellingPrice: 100, costPrice: 80, stockQuantity: 20 })).body.data.id;
  }, 60_000);
  afterAll(() => { vi.unstubAllGlobals(); });

  it("answers a question through a read-only tool and keeps the conversation", async () => {
    script = [[{ functionCall: { name: "find_products", args: { query: "unga" } } }], [{ text: "You have 10 Unga." }]];
    const r = await converse(ctx(), "how many unga do I have");
    expect(r.speech).toBe("You have 10 Unga.");
    expect(modelCalls).toBeGreaterThan(0);
  });

  it("a sale is read back first and saved only after a plain yes, without asking the model", async () => {
    const before = await salesCount();
    script = [[{ functionCall: { name: "propose_sale", args: { items: [{ productId: unga, quantity: 2 }], paymentMethod: "cash" } } }]];
    const r = await converse(ctx(), "sell two unga for cash");
    expect(r.speech).toMatch(/Sell 2 Unga, total 400 shillings, paid in cash\. Say yes to confirm/);
    expect(await salesCount()).toBe(before);
    expect(await stock(unga)).toBe(10);
    const calls = modelCalls;
    const done = await converse(ctx(), "yes");
    expect(modelCalls).toBe(calls);
    expect(done.speech).toMatch(/^Done\. Sale .* recorded for 400 shillings/);
    expect(await salesCount()).toBe(before + 1);
    expect(await stock(unga)).toBe(8);
    // Saying yes again does nothing: there is nothing pending.
    script = [[{ text: "Yes to what?" }]];
    await converse(ctx(), "yes");
    expect(await salesCount()).toBe(before + 1);
  });

  it("no cancels, and any other words drop the proposal", async () => {
    script = [[{ functionCall: { name: "propose_stock_change", args: { productId: sugar, kind: "remove", quantity: 5 } } }]];
    expect((await converse(ctx(), "remove 5 sugar")).speech).toMatch(/Remove 5 Sugar from stock\. Say yes/);
    expect((await converse(ctx(), "no")).speech).toMatch(/cancelled/);
    expect(await stock(sugar)).toBe(20);

    script = [[{ functionCall: { name: "propose_stock_change", args: { productId: sugar, kind: "remove", quantity: 5 } } }], [{ text: "It is fine." }]];
    await converse(ctx(), "remove 5 sugar");
    await converse(ctx(), "actually what is the weather like");
    script = [[{ text: "Nothing to confirm." }]];
    await converse(ctx(), "yes");
    expect(await stock(sugar)).toBe(20);
  });

  it("stock add, remove and set count change the branch stock after yes", async () => {
    for (const [kind, q, expected] of [["add", 5, 25], ["remove", 3, 22], ["set_count", 18, 18]] as const) {
      script = [[{ functionCall: { name: "propose_stock_change", args: { productId: sugar, kind, quantity: q } } }]];
      await converse(ctx(), "do it");
      const r = await converse(ctx(), "yes");
      expect(r.speech, r.speech).toMatch(/^Done/);
      expect(await stock(sugar)).toBe(expected);
    }
  });

  it("a key without actions, or a role without the permission, cannot even propose", async () => {
    script = [[{ functionCall: { name: "propose_sale", args: { items: [{ productId: unga, quantity: 1 }], paymentMethod: "cash" } } }], [{ text: "I cannot do that." }]];
    const n = await salesCount();
    await converse(ctx({ canAct: false }, "k2"), "sell one unga");
    await converse(ctx({}, "k2"), "yes");
    expect(await salesCount()).toBe(n);

    script = [[{ functionCall: { name: "propose_sale", args: { items: [{ productId: unga, quantity: 1 }], paymentMethod: "cash" } } }], [{ text: "Not allowed." }]];
    const r = await converse(ctx({ perms: new Set(["reports.view"]) }, "k3"), "sell one unga");
    expect(r.speech).toBe("Not allowed.");
    expect(await salesCount()).toBe(n);
  });

  it("refuses a sale on credit without a customer, and an invalid product id", async () => {
    script = [[{ functionCall: { name: "propose_sale", args: { items: [{ productId: unga, quantity: 1 }], paymentMethod: "credit" } } }], [{ text: "Who is it for?" }]];
    expect((await converse(ctx({}, "k4"), "sell one unga on credit")).speech).toBe("Who is it for?");
    script = [[{ functionCall: { name: "propose_sale", args: { items: [{ productId: "x'; drop table products;--", quantity: 1 }], paymentMethod: "cash" } } }], [{ text: "Which product?" }]];
    expect((await converse(ctx({}, "k4"), "sell something")).speech).toBe("Which product?");
  });

  it("falls back to the next model when Google says a model is not available", async () => {
    const urls: string[] = [];
    fake.mockImplementationOnce(async (u: any) => { urls.push(String(u)); return new Response('{"error":{"code":404}}', { status: 404 }); });
    script = [[{ text: "Hello from the second model." }]];
    expect((await converse(ctx({}, "k6"), "hello there")).speech).toBe("Hello from the second model.");
    expect(urls[0]).toContain("gemini-3.5-flash-lite");
  });

  it("a failed model call surfaces as an error so the caller can fall back", async () => {
    fake.mockImplementationOnce(async () => new Response("{}", { status: 500 }));
    await expect(converse(ctx({}, "k5"), "hello")).rejects.toThrow();
  });
});
