import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { get, post, put } from "../support/http.js";
import { createCustomer, createProduct, registerTenant, type Tenant } from "../support/seed.js";

describe("customer loyalty points", () => {
  let t: Tenant, pid: string, cust: string;
  const sale = (body: Record<string, unknown>, qty = 1, price = 1000) =>
    post("/sales", t, { amountPaid: qty * price, paymentMethod: "cash", items: [{ productId: pid, quantity: qty, unitPrice: price }], ...body });
  const points = async () => (await get(`/loyalty/customers/${cust}`, t)).body.data.points as number;

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Loyal Shop");
    pid = (await createProduct(t, { name: "Soap", costPrice: 400, sellingPrice: 1000, stockQuantity: 100 })).id;
    cust = (await createCustomer(t, "Wanjiku")).id;
  }, 60_000);

  it("is off until the owner switches it on: no points, none can be used", async () => {
    expect((await get("/loyalty", t)).body.data).toMatchObject({ enabled: false, spendPerPoint: 100, pointValue: 1 });
    const r = await sale({ customerId: cust });
    expect(r.status).toBe(201);
    expect(r.body.data.loyalty).toBeNull();
    expect(await points()).toBe(0);
    expect((await sale({ customerId: cust, redeemPoints: 1 })).status).toBe(400);
  });

  it("validates the settings", async () => {
    expect((await put("/loyalty", t, { enabled: true, spendPerPoint: 0, pointValue: 1 })).status).toBe(400);
    expect((await put("/loyalty", t, { enabled: true, spendPerPoint: 100, pointValue: -1 })).status).toBe(400);
    expect((await put("/loyalty", t, { enabled: "yes", spendPerPoint: 100, pointValue: 1 })).status).toBe(400);
    expect((await put("/loyalty", t, { enabled: true, spendPerPoint: 100, pointValue: 1 })).status).toBe(200);
  });

  it("earns 1 point per KES 100 actually paid, and only for a named customer", async () => {
    const r = await sale({ customerId: cust }, 2, 1000); // KES 2,000 paid
    expect(r.body.data.loyalty).toMatchObject({ earned: 20, redeemed: 0, balance: 20 });
    expect((await sale({}, 1, 1000)).body.data.loyalty).toBeNull();
    const partial = await sale({ customerId: cust, amountPaid: 250 }); // pays KES 250 of 1,000
    expect(partial.body.data.loyalty.earned).toBe(2);
    expect(await points()).toBe(22);
  });

  it("uses points as a discount, and never lets a customer spend more than they have", async () => {
    expect((await sale({ customerId: cust, redeemPoints: 23, amountPaid: 1 })).status).toBe(400);
    expect(await points()).toBe(22);
    expect((await sale({ redeemPoints: 5 })).status).toBe(400); // needs a customer
    const r = await sale({ customerId: cust, redeemPoints: 10, amountPaid: 990 });
    expect(r.status).toBe(201);
    expect(Number(r.body.data.totalAmount ?? r.body.data.total)).toBe(990);
    expect(r.body.data.loyalty).toMatchObject({ redeemed: 10, earned: 9, balance: 21 });
  });

  it("a voided sale takes back points it gave and returns points it used", async () => {
    const before = await points();
    const r = await sale({ customerId: cust, redeemPoints: 5, amountPaid: 995 });
    expect(await points()).toBe(before - 5 + 9);
    expect((await post(`/sales/${r.body.data.id}/void`, t, { reason: "Wrong item", refundMethod: "cash" })).status).toBe(200);
    expect(await points()).toBe(before);
    const kinds = (await get(`/loyalty/customers/${cust}`, t)).body.data.events.map((e: any) => e.kind);
    expect(kinds.slice(0, 2)).toEqual(["reverse", "reverse"]);
  });

  it("owner can adjust points with a reason but never below zero", async () => {
    const before = await points();
    expect((await post(`/loyalty/customers/${cust}/adjust`, t, { points: 50, note: "Birthday gift" })).body.data.points).toBe(before + 50);
    expect((await post(`/loyalty/customers/${cust}/adjust`, t, { points: -100000, note: "x" })).status).toBe(400);
    expect((await post(`/loyalty/customers/${cust}/adjust`, t, { points: 5, note: "" })).status).toBe(400);
    const [{ n }] = await query<any>(`select count(*)::int n from loyalty_events where kind = 'adjust'`);
    expect(n).toBe(1);
  });

  it("keeps each business's points to itself", async () => {
    const other = await registerTenant("Other Shop");
    expect((await get(`/loyalty/customers/${cust}`, other)).status).toBe(404);
    expect((await get("/loyalty", other)).body.data.enabled).toBe(false);
  });
});
