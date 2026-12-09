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
let bodies: any[] = [];
const realFetch = globalThis.fetch;
const fake = vi.fn(async (url: any, init?: any) => {
  if (!String(url).includes("generativelanguage.googleapis.com")) return realFetch(url, init);
  modelCalls++;
  try { bodies.push(JSON.parse(init.body)); } catch { /* not json */ }
  const parts = script.shift() ?? [{ text: "Sorry." }];
  return new Response(JSON.stringify({ candidates: [{ content: { parts } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
});

describe("conversational assistant (pretend AI)", () => {
  let t: Tenant, unga = "", sugar = "", fromBranch = "", toBranch = "";
  let converse: typeof import("../../src/assistant/agent.js").converse;
  const ctx = (over: Record<string, unknown> = {}, id = "k1") => ({ businessId: BigInt(t.businessId), userId: BigInt(t.userId), keyId: id, lang: "en" as "en" | "sw", canAct: true, modules: new Set(["purchasing", "documents", "assistant"]), perms: new Set(["sales.void", "sales.create", "inventory.adjust", "stock.transfer", "reports.view", "expenses.manage", "customers.manage", "products.manage", "payments.create"]), branchId: null, canSeeAllBranches: true, ...over });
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

  // What the last tool returned to the (pretend) AI.
  const toolResult = () => {
    const last = bodies[bodies.length - 1];
    const part = last.contents[last.contents.length - 1].parts[0].functionResponse;
    return part.response.result as any;
  };
  const useTool = async (name: string, args: Record<string, unknown>, c = ctx({}, `kt-${name}`)) => {
    bodies = [];
    script = [[{ functionCall: { name, args } }], [{ text: "ok" }]];
    await converse(c, `run ${name}`);
    return toolResult();
  };

  it("reads sales, receipts, customers, expenses, staff, stock and the audit trail", async () => {
    const cust = (await post("/customers", t, { name: "Mama Njeri", phone: "0711000000" })).body.data.id;
    const sale = (await post("/sales", t, { customerId: cust, items: [{ productId: sugar, quantity: 3, unitPrice: 100 }], amountPaid: 100, paymentMethod: "cash" })).body.data;
    await post("/expenses", t, { category: "Rent", amount: 5000, paymentMethod: "cash" });
    const sales = await useTool("recent_sales", {});
    expect(sales.sales.length).toBeGreaterThan(0);
    expect(sales.sales.some((x: any) => x.customer === "Mama Njeri" && x.total === 300)).toBe(true);
    const det = await useTool("sale_details", { receiptNumber: sale.receiptNumber });
    expect(det).toMatchObject({ total: 300, paid: 100, stillOwed: 200, customer: "Mama Njeri" });
    expect(det.items[0]).toMatchObject({ name: "Sugar", q: 3 });
    expect((await useTool("sale_details", { receiptNumber: "NOPE-1" })).error).toMatch(/No sale/);
    expect(await useTool("customer_details", { customerId: cust })).toMatchObject({ name: "Mama Njeri", owes: 200 });
    expect((await useTool("list_expenses", {})).total).toBe(5000);
    expect((await useTool("sales_by_staff", {})).staff.length).toBeGreaterThan(0);
    expect((await useTool("stock_by_branch", { productId: sugar })).branches.length).toBeGreaterThan(0);
    expect((await useTool("stock_history", { productId: sugar })).movements.length).toBeGreaterThan(0);
    expect((await useTool("list_employees", {})).employees.length).toBeGreaterThan(0);
    expect((await useTool("audit_trail", {})).events).toBeDefined();
    expect((await useTool("suppliers_owed", {})).suppliers).toEqual([]);
    expect((await useTool("unpaid_invoices", {})).invoices).toEqual([]);
    // A module that is off hides its tools: the AI is told it is not switched on.
    expect((await useTool("suppliers_owed", {}, ctx({ modules: new Set(["assistant"]) }, "kt-off"))).error).toMatch(/not switched on/);
  });

  it("records an expense, a customer, a product and a price change only after yes", async () => {
    const run = async (name: string, args: Record<string, unknown>, id: string) => {
      script = [[{ functionCall: { name, args } }]];
      const r = await converse(ctx({}, id), `do ${name}`);
      expect(r.speech).toMatch(/Say yes to confirm/);
      return r;
    };
    const exp0 = Number((await query<any>(`select count(*)::int as n from expenses where business_id = $1`, [t.businessId]))[0].n);
    await run("propose_expense", { category: "Transport", amount: 1200, paymentMethod: "mpesa" }, "e1");
    expect(Number((await query<any>(`select count(*)::int as n from expenses where business_id = $1`, [t.businessId]))[0].n)).toBe(exp0);
    expect((await converse(ctx({}, "e1"), "yes")).speech).toMatch(/^Done/);
    expect(Number((await query<any>(`select count(*)::int as n from expenses where business_id = $1 and category = 'Transport'`, [t.businessId]))[0].n)).toBe(1);

    await run("propose_new_customer", { name: "Baba Otieno", phone: "0722000000" }, "e2");
    await converse(ctx({}, "e2"), "yes");
    expect((await query<any>(`select phone from customers where business_id = $1 and name = 'Baba Otieno'`, [t.businessId]))[0].phone).toBe("0722000000");

    await run("propose_price_change", { productId: sugar, sellingPrice: 120 }, "e3");
    await converse(ctx({}, "e3"), "yes");
    expect(Number((await query<any>(`select selling_price::float as p from products where public_id = $1::uuid`, [sugar]))[0].p)).toBe(120);

    await run("propose_new_product", { name: "Rice 1kg", sellingPrice: 250, costPrice: 200, openingStock: 12 }, "e4");
    await converse(ctx({}, "e4"), "yes");
    expect(Number((await query<any>(`select stock_quantity::float as q from products where business_id = $1 and name = 'Rice 1kg'`, [t.businessId]))[0].q)).toBe(12);

    // A role without the permission cannot even prepare it.
    script = [[{ functionCall: { name: "propose_expense", args: { category: "X", amount: 5 } } }], [{ text: "Not allowed." }]];
    expect((await converse(ctx({ perms: new Set(["reports.view"]) }, "e5"), "add expense")).speech).toBe("Not allowed.");
  });

  it("receives a customer's payment against their oldest unpaid sales", async () => {
    const [c] = await query<any>(`select public_id::text as id, balance::float as b from customers where business_id = $1 and name = 'Mama Njeri'`, [t.businessId]);
    expect(c.b).toBe(200);
    script = [[{ functionCall: { name: "propose_customer_payment", args: { customerId: c.id, amount: 500 } } }], [{ text: "She only owes 200." }]];
    expect((await converse(ctx({}, "p1"), "Mama Njeri paid 500")).speech).toBe("She only owes 200.");
    script = [[{ functionCall: { name: "propose_customer_payment", args: { customerId: c.id, amount: 150 } } }]];
    expect((await converse(ctx({}, "p2"), "Mama Njeri paid 150")).speech).toMatch(/Receive 150 shillings cash from Mama Njeri, who owes 200 shillings\. That leaves 50 shillings/);
    expect((await converse(ctx({}, "p2"), "yes")).speech).toMatch(/^Done\. 150 shillings received/);
    expect(Number((await query<any>(`select balance::float as b from customers where public_id = $1::uuid`, [c.id]))[0].b)).toBe(50);
  });

  it("voiding a sale needs the words 'confirm void', not just yes, and restores stock and refunds", async () => {
    const sale = (await post("/sales", t, { items: [{ productId: unga, quantity: 1, unitPrice: 200 }], amountPaid: 200, paymentMethod: "cash" })).body.data;
    const before = await stock(unga);
    const status = async () => (await query<any>(`select status from sales where receipt_number = $1 and business_id = $2`, [sale.receiptNumber, t.businessId]))[0].status;
    script = [[{ functionCall: { name: "propose_void_sale", args: { receiptNumber: sale.receiptNumber, reason: "customer returned it" } } }]];
    const r = await converse(ctx({}, "v1"), "void that sale");
    expect(r.speech).toMatch(/Void sale .* for 200 shillings, and refund 200 shillings in cash\. Reason: customer returned it\. This cannot be undone\. Say confirm void/);
    expect((await converse(ctx({}, "v1"), "yes")).speech).toMatch(/say confirm void/i);
    expect(await status()).toBe("completed");
    expect((await converse(ctx({}, "v1"), "confirm void")).speech).toMatch(/^Done\. Sale .* is voided and 200 shillings refunded/);
    expect(await status()).toBe("voided");
    expect(await stock(unga)).toBe(before + 1);
    // Cancel path, and a role without sales.void cannot prepare it.
    const sale2 = (await post("/sales", t, { items: [{ productId: unga, quantity: 1, unitPrice: 200 }], amountPaid: 200, paymentMethod: "cash" })).body.data;
    script = [[{ functionCall: { name: "propose_void_sale", args: { receiptNumber: sale2.receiptNumber, reason: "test" } } }]];
    await converse(ctx({}, "v2"), "void it");
    expect((await converse(ctx({}, "v2"), "no")).speech).toMatch(/cancelled/);
    script = [[{ functionCall: { name: "propose_void_sale", args: { receiptNumber: sale2.receiptNumber, reason: "test" } } }], [{ text: "Not allowed." }]];
    expect((await converse(ctx({ perms: new Set(["reports.view"]) }, "v3"), "void it")).speech).toBe("Not allowed.");
    expect((await query<any>(`select status from sales where receipt_number = $1 and business_id = $2`, [sale2.receiptNumber, t.businessId]))[0].status).toBe("completed");
  });

  it("speaks Kiswahili read-backs and accepts ndio and hapana", async () => {
    const sw = (id: string) => ctx({ lang: "sw" as const }, id);
    script = [[{ functionCall: { name: "propose_sale", args: { items: [{ productId: sugar, quantity: 1 }], paymentMethod: "cash" } } }]];
    const r = await converse(sw("s1"), "uza sukari moja");
    expect(r.speech).toMatch(/^Uza 1 Sugar, jumla 120 shilingi, malipo ya pesa taslimu\. Sema ndio kuthibitisha, au hapana kughairi\.$/);
    const n = await salesCount();
    expect((await converse(sw("s1"), "ndio")).speech).toMatch(/^Imekamilika\. Mauzo .* yamerekodiwa kwa 120 shilingi/);
    expect(await salesCount()).toBe(n + 1);
    script = [[{ functionCall: { name: "propose_sale", args: { items: [{ productId: sugar, quantity: 1 }], paymentMethod: "cash" } } }]];
    await converse(sw("s2"), "uza sukari moja");
    expect((await converse(sw("s2"), "hapana")).speech).toMatch(/imeghairiwa/);
    expect(await salesCount()).toBe(n + 1);
    // The language reaches the model.
    bodies = []; script = [[{ text: "Habari." }]];
    await converse(sw("s3"), "habari");
    expect(JSON.stringify(bodies[0].systemInstruction)).toContain("Kiswahili");
  });

  it("gives a day summary from the shop's own numbers", async () => {
    const r = await useTool("business_summary", { period: "today" });
    expect(r.summary).toHaveLength(6);
    expect(r.summary[0].answer).toMatch(/sold|No sales/);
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

  it("stops using the AI after the daily allowance and says so", async () => {
    await query(`update businesses set modules = array_append(modules, 'assistant') where id = $1 and not ('assistant' = any(modules))`, [t.businessId]);
    const { createKey, voiceAsk, usageToday } = await import("../../src/assistant/voice-keys.js");
    const made = await createKey(BigInt(t.businessId), BigInt(t.userId), "limit test");
    process.env.ASSISTANT_DAILY_LIMIT = "2";
    try {
      script = [[{ text: "One." }], [{ text: "Two." }]];
      expect((await voiceAsk(made.key, "hello one")).speech).toBe("One.");
      expect((await voiceAsk(made.key, "hello two")).speech).toBe("Two.");
      const third = await voiceAsk(made.key, "how much did i sell today") as any;
      expect(third.aiNote).toMatch(/limit \(2 questions\) is used up/);
      expect(third.speech).not.toBe("Two.");
      expect(await usageToday(BigInt(t.businessId))).toMatchObject({ today: 2, limit: 2 });
    } finally { delete process.env.ASSISTANT_DAILY_LIMIT; }
  });
});
