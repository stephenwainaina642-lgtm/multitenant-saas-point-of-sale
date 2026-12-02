import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { get, post } from "../support/http.js";
import { createProduct, registerTenant, type Tenant } from "../support/seed.js";

describe("smart reorder and profit insights", () => {
  let t: Tenant;
  const ids: Record<string, string> = {};
  const sell = async (key: string, quantity: number, unitPrice: number) =>
    expect((await post("/sales", t, { amountPaid: quantity * unitPrice, paymentMethod: "cash", items: [{ productId: ids[key], quantity, unitPrice }] })).status).toBe(201);

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Insight Shop");
    ids.fast = (await createProduct(t, { name: "Rose Oud", costPrice: 1000, sellingPrice: 2500, stockQuantity: 10, minimumStock: 2 })).id;
    ids.stuck = (await createProduct(t, { name: "Dusty Musk", costPrice: 800, sellingPrice: 2000, stockQuantity: 50 })).id;
    ids.old = (await createProduct(t, { name: "Old Amber", costPrice: 500, sellingPrice: 1500, stockQuantity: 5 })).id;
    ids.thin = (await createProduct(t, { name: "Thin Margin", costPrice: 970, sellingPrice: 1000, stockQuantity: 100 })).id;
    ids.plenty = (await createProduct(t, { name: "Plenty", costPrice: 100, sellingPrice: 300, stockQuantity: 500 })).id;
    await sell("fast", 9, 2500);
    await sell("old", 1, 1500);
    await query(`update sales set sale_date = now() - interval '90 days' where id = (select s.id from sales s join sale_items i on i.sale_id = s.id where i.product_id = (select id from products where public_id = $1))`, [ids.old]);
    await sell("thin", 3, 1000);
    await sell("plenty", 2, 300);
  }, 60_000);

  const insights = async (qs = "") => (await get(`/reports/insights${qs}`, t)).body.data;

  it("suggests reordering what will run out within a week, with how much to buy", async () => {
    const d = await insights();
    const r = d.reorder.find((x: any) => x.name === "Rose Oud");
    expect(r).toMatchObject({ stock: 1, soldPerDay: 0.3, outOfStock: false });
    expect(r.daysLeft).toBeCloseTo(3.3, 1);
    expect(r.suggestedBuy).toBe(4); // two weeks at 0.3 a day is 4.2, minus 1 in stock
    expect(d.reorder.map((x: any) => x.name)).not.toContain("Plenty"); // 498 left at 0.07 a day: no worry
    expect(d.reorder.map((x: any) => x.name)).not.toContain("Dusty Musk"); // never sells, nothing to reorder
  });
  it("ranks the fast movers", async () => {
    const d = await insights();
    expect(d.fast[0]).toMatchObject({ name: "Rose Oud", unitsSold: 9 });
  });
  it("lists stuck stock and the money tied up in it", async () => {
    const d = await insights();
    expect(d.dead.items.map((x: any) => x.name).sort()).toEqual(["Dusty Musk", "Old Amber"]);
    const musk = d.dead.items.find((x: any) => x.name === "Dusty Musk");
    expect(musk.capitalTied).toBe(40000);
    expect(musk.lastSoldAt).toBeNull();
    expect(d.dead.capitalTied).toBe(40000 + 4 * 500);
    expect(d.dead.items[0].name).toBe("Dusty Musk"); // most money tied up first
    // a longer "stuck" window leaves the 90-day-old seller out only when it is longer than 90 days
    expect((await insights("?deadDays=120")).dead.items.map((x: any) => x.name)).toEqual(["Dusty Musk"]);
  });
  it("shows where the profit comes from and which products earn almost nothing", async () => {
    const d = await insights();
    expect(d.topProfit[0]).toMatchObject({ name: "Rose Oud", revenue: 22500, profit: 13500, marginPct: 60 });
    expect(d.lowMargin).toHaveLength(1);
    expect(d.lowMargin[0]).toMatchObject({ name: "Thin Margin", marginPct: 3 });
  });
  it("ignores voided sales and keeps its window within limits", async () => {
    const [{ id }] = await query<any>(`select s.public_id::text id from sales s join sale_items i on i.sale_id = s.id where i.product_id = (select id from products where public_id = $1)`, [ids.thin]);
    expect((await post(`/sales/${id}/void`, t, { reason: "Test", refundMethod: "cash" })).status).toBe(200);
    const d = await insights("?days=1");
    expect(d.days).toBe(7); // clamped
    expect(d.lowMargin).toHaveLength(0);
    expect(d.productsAnalysed).toBe(5);
  });
  it("needs a signed-in user with report access", async () => {
    expect((await get("/reports/insights", { ...t, token: "" } as any)).status).toBe(401);
  });
});
