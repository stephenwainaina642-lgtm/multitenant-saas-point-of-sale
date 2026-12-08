import { describe, it, expect, beforeAll } from "vitest";
import { resetData, query } from "../support/db.js";
import { get, post, del } from "../support/http.js";
import { createProduct, registerTenant, stockOf, type Tenant } from "../support/seed.js";

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe("expiry dates", () => {
  let t: Tenant, other: Tenant, milk: string, yogurt: string;

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Fresh Mart");
    other = await registerTenant("Other Fresh Mart");
    milk = (await createProduct(t, { name: "Milk 500ml", costPrice: 50, sellingPrice: 65, stockQuantity: 0 })).id;
    yogurt = (await createProduct(t, { name: "Yogurt", costPrice: 40, sellingPrice: 60, stockQuantity: 0 })).id;
    await query(`update businesses set modules = array_append(modules, 'supermarket') where id in ($1, $2)`, [t.businessId, other.businessId]);
  }, 60_000);

  it("records deliveries and books them into stock when asked", async () => {
    expect((await post("/expiry", t, { productId: milk, batchNo: "M-OLD", expiryDate: inDays(-2), quantity: 10, addToStock: true })).status).toBe(201);
    expect((await post("/expiry", t, { productId: milk, batchNo: "M-MID", expiryDate: inDays(10), quantity: 20, addToStock: true })).status).toBe(201);
    expect((await post("/expiry", t, { productId: milk, batchNo: "M-NEW", expiryDate: inDays(90), quantity: 30, addToStock: true })).status).toBe(201);
    expect(await stockOf(milk)).toBe(60);
    // recorded without adding stock
    expect((await post("/expiry", t, { productId: yogurt, expiryDate: inDays(5), quantity: 4 })).status).toBe(201);
    expect(await stockOf(yogurt)).toBe(0);
  });

  it("rejects bad input", async () => {
    expect((await post("/expiry", t, { productId: milk, expiryDate: "tomorrow", quantity: 5 })).status).toBe(400);
    expect((await post("/expiry", t, { productId: milk, expiryDate: inDays(5), quantity: 0 })).status).toBe(400);
    expect((await post("/expiry", t, { productId: "bad", expiryDate: inDays(5), quantity: 5 })).status).toBe(400);
    expect((await post("/expiry", other, { productId: milk, expiryDate: inDays(5), quantity: 5 })).status).toBe(404);
  });

  it("works out what is left per delivery, selling the oldest first", async () => {
    // 60 on the shelf; 15 sold. The oldest (10 expired) goes first, then 5 of the middle delivery.
    expect((await post("/sales", t, { amountPaid: 975, paymentMethod: "cash", items: [{ productId: milk, quantity: 15, unitPrice: 65 }] })).status).toBe(201);
    const left = (await get(`/expiry/product/${milk}`, t)).body.data;
    expect(left.map((b: any) => [b.batchNo, b.remaining])).toEqual([["M-OLD", "0.000"], ["M-MID", "15.000"], ["M-NEW", "30.000"]]);
  });

  it("lists only what is still on the shelf and expired or expiring", async () => {
    // Make the expired delivery physically present again: 55 units on the shelf means the oldest 10 are still there.
    await query(`update branch_stock set quantity = 55 where product_id = (select id from products where public_id = $1)`, [milk]);
    const r = (await get("/expiry/soon?days=30", t)).body.data;
    expect(r.items[0]).toMatchObject({ batchNo: "M-OLD", status: "expired", remaining: "5.000", value: 250 });
    expect(r.items.some((i: any) => i.batchNo === "M-MID" && i.status === "soon" && i.remaining === "20.000")).toBe(true);
    expect(r.items.some((i: any) => i.batchNo === "M-NEW")).toBe(false); // 90 days away
    expect(r.items.some((i: any) => i.productName === "Yogurt")).toBe(false); // no stock of it
    expect(r.totals).toMatchObject({ expired: 1, expiredValue: 250 });
  });

  it("is closed to a business without the Supermarket pack", async () => {
    const plain = await registerTenant("Plain Shop");
    for (const path of ["/expiry/soon", "/promotions", "/stocktakes"]) {
      const r = await get(path, plain);
      expect(r.status, path).toBe(403);
      expect(r.body.message).toMatch(/Supermarket pack/);
    }
  });

  it("is per business and can be deleted", async () => {
    expect((await get("/expiry/soon", other)).body.data.items).toHaveLength(0);
    const id = (await get(`/expiry/product/${milk}`, t)).body.data[0].id;
    expect((await del(`/expiry/${id}`, other)).status).toBe(404);
    expect((await del(`/expiry/${id}`, t)).status).toBe(200);
    expect((await get(`/expiry/product/${milk}`, t)).body.data).toHaveLength(2);
  });
});
