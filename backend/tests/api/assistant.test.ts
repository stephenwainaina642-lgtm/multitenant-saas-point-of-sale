import { describe, it, expect, beforeAll } from "vitest";
import { resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { addEmployee, registerTenant, type Tenant } from "../support/seed.js";

const BASE = `http://localhost:${loadTestConfig().apiPort}/api`;
const call = async (method: string, path: string, t: Tenant, body?: unknown) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { "Content-Type": "application/json", "X-Auth-Mode": "bearer", Authorization: `Bearer ${t.token}`, "X-Business-ID": t.businessPublicId }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as any };
};

describe("Ask nexaPOS", () => {
  let shop: Tenant, other: Tenant, clerk: Tenant;
  const ask = async (t: Tenant, question: string) => (await call("POST", "/assistant/ask", t, { question })).body.data;

  beforeAll(async () => {
    await resetData();
    shop = await registerTenant("Ask Shop");
    other = await registerTenant("Someone Else");
    clerk = await addEmployee(shop, "cashier");
    const mk = async (name: string, price: number, cost: number, stock: number, min = 0) => (await call("POST", "/products", shop, { name, sellingPrice: price, costPrice: cost, stockQuantity: stock, minimumStock: min })).body.data.id;
    const unga = await mk("Unga Pembe 2kg", 200, 150, 10, 5);
    const milk = await mk("Fresh Milk 500ml", 60, 45, 3, 10);
    await mk("Sugar 1kg", 180, 140, 0, 2);
    await call("POST", "/sales", shop, { items: [{ productId: unga, quantity: 3, unitPrice: 200 }], amountPaid: 600, paymentMethod: "cash" });
    await call("POST", "/sales", shop, { items: [{ productId: milk, quantity: 2, unitPrice: 60 }], amountPaid: 120, paymentMethod: "mpesa", paymentReference: "QWE12ABCDE" });
    const cust = (await call("POST", "/customers", shop, { name: "Mama Njeri", creditLimit: "5000" })).body.data.id;
    await call("POST", "/sales", shop, { customerId: cust, items: [{ productId: unga, quantity: 1, unitPrice: 200 }], amountPaid: 50, paymentMethod: "cash" });
    await call("POST", "/expenses", shop, { category: "Transport", amount: 300 });
    await call("POST", "/expenses", shop, { category: "Rent", amount: 1000 });
    // another business's numbers must never show up
    const o = (await call("POST", "/products", other, { name: "Unga Secret", sellingPrice: 999, costPrice: 1, stockQuantity: 99 })).body.data.id;
    await call("POST", "/sales", other, { items: [{ productId: o, quantity: 1, unitPrice: 999 }], amountPaid: 999, paymentMethod: "cash" });
  }, 90_000);

  it("is for people who can see reports, and needs a question", async () => {
    expect((await call("POST", "/assistant/ask", clerk, { question: "sales today" })).status).toBe(403);
    expect((await call("POST", "/assistant/ask", shop, { question: "  " })).status).toBe(400);
    expect((await call("POST", "/assistant/ask", shop, { question: "x".repeat(301) })).status).toBe(400);
    expect((await call("POST", "/assistant/ask", shop, {})).status).toBe(400);
  });

  it("answers today's sales from this business only, with the payment split", async () => {
    const a = await ask(shop, "How much did I sell today?");
    expect(a.intent).toBe("sales");
    expect(a.answer).toContain("KSh 920");
    expect(a.answer).toContain("3 sales");
    expect(a.rows.map((r: any) => r.label)).toEqual(expect.arrayContaining(["Cash", "Mpesa"]));
    expect(JSON.stringify(a)).not.toContain("999");
  });

  it("answers profit", async () => {
    const p = await ask(shop, "what was my profit today");
    expect(p.intent).toBe("profit");
    expect(p.rows.find((r: any) => r.label === "Estimated profit").value).toBe("KSh 230"); // unga 4 x 50 + milk 2 x 15
  });

  it("lists who owes money", async () => {
    const a = await ask(shop, "who owes me money?");
    expect(a.intent).toBe("debtors");
    expect(a.rows[0]).toMatchObject({ label: "Mama Njeri", value: "KSh 150" });
  });

  it("lists low stock and out of stock", async () => {
    const low = await ask(shop, "what is running low?");
    expect(low.intent).toBe("low_stock");
    expect(low.rows.map((r: any) => r.label)).toEqual(expect.arrayContaining(["Fresh Milk 500ml", "Sugar 1kg"]));
    expect(low.rows.map((r: any) => r.label)).not.toContain("Unga Pembe 2kg");
    const out = await ask(shop, "what is out of stock");
    expect(out.rows.map((r: any) => r.label)).toEqual(["Sugar 1kg"]);
  });

  it("answers expenses by category", async () => {
    const a = await ask(shop, "expenses this month");
    expect(a.intent).toBe("expenses");
    expect(a.answer).toContain("KSh 1,300");
    expect(a.rows[0]).toMatchObject({ label: "Rent", value: "KSh 1,000" });
  });

  it("ranks best sellers", async () => {
    const a = await ask(shop, "top 2 products this week");
    expect(a.intent).toBe("top_products");
    expect(a.rows).toHaveLength(2);
    expect(a.rows[0].label).toContain("Unga Pembe 2kg");
  });

  it("finds stock and price of a named item without leaking other businesses", async () => {
    const s = await ask(shop, "how many unga do I have?");
    expect(s.intent).toBe("product");
    expect(s.answer).toContain("Unga Pembe 2kg");
    expect(s.answer).toMatch(/6/); // 10 minus 4 sold
    expect(JSON.stringify(s)).not.toContain("Secret");
    const price = await ask(shop, "what is the price of milk");
    expect(price.answer).toContain("KSh 60");
  });

  it("says what it can do when it does not understand", async () => {
    const a = await ask(shop, "tell me a joke");
    expect(a.intent).toBe("unknown");
    expect(a.suggestions.length).toBeGreaterThan(3);
  });
});
