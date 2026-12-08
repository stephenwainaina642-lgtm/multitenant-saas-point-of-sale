import { describe, it, expect, beforeAll } from "vitest";
import { resetData, query } from "../support/db.js";
import { get, post, put, del } from "../support/http.js";
import { createProduct, registerTenant, stockOf, type Tenant } from "../support/seed.js";

describe("stock-take", () => {
  let t: Tenant, other: Tenant, a: string, b: string, c: string, st: string;

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Count Mart");
    other = await registerTenant("Other Count Mart");
    await query(`update businesses set modules = array_append(modules, 'supermarket') where id in ($1, $2)`, [t.businessId, other.businessId]);
    a = (await createProduct(t, { name: "Rice 1kg", costPrice: 100, sellingPrice: 150, stockQuantity: 20 })).id;
    b = (await createProduct(t, { name: "Beans 1kg", costPrice: 80, sellingPrice: 120, stockQuantity: 10 })).id;
    c = (await createProduct(t, { name: "Salt", costPrice: 20, sellingPrice: 30, stockQuantity: 5 })).id;
    st = (await post("/stocktakes", t, { name: "December count" })).body.data.id;
  }, 60_000);

  it("records counts, replaces a recount and shows differences worth money", async () => {
    expect((await put(`/stocktakes/${st}/count`, t, { productId: a, counted: 18 })).status).toBe(200);
    expect((await put(`/stocktakes/${st}/count`, t, { productId: b, counted: 12 })).status).toBe(200);
    expect((await put(`/stocktakes/${st}/count`, t, { productId: b, counted: 11 })).status).toBe(200); // recount
    await put(`/stocktakes/${st}/count`, t, { productId: c, counted: 5 }); // no difference
    const d = (await get(`/stocktakes/${st}`, t)).body.data;
    expect(d.linesCounted).toBe(3);
    const rice = d.lines.find((l: any) => l.name === "Rice 1kg"), beans = d.lines.find((l: any) => l.name === "Beans 1kg");
    expect(rice).toMatchObject({ expected: "20.000", counted: "18.000", variance: "-2.000", varianceValue: -200 });
    expect(beans).toMatchObject({ variance: "1.000", varianceValue: 80 });
    expect(d.totals).toMatchObject({ gain: 80, loss: 200, net: -120, withDifference: 2 });
    expect(await stockOf(a)).toBe(20); // nothing changes until approval
  });

  it("rejects bad counts, unknown products and other people's stock-takes", async () => {
    expect((await put(`/stocktakes/${st}/count`, t, { productId: a, counted: -1 })).status).toBe(400);
    expect((await put(`/stocktakes/${st}/count`, t, { productId: a, counted: "abc" })).status).toBe(400);
    expect((await put(`/stocktakes/${st}/count`, t, { productId: "00000000-0000-4000-8000-000000000000", counted: 1 })).status).toBe(404);
    expect((await get(`/stocktakes/${st}`, other)).status).toBe(404);
    expect((await put(`/stocktakes/${st}/count`, other, { productId: a, counted: 1 })).status).toBe(404);
    expect((await post(`/stocktakes/${st}/approve`, other, {})).status).toBe(404);
  });

  it("approval applies only the difference, so sales made after counting are kept", async () => {
    // 3 Rice sold after the shelf was counted (system 20 -> 17), shelf count said 18 against 20, difference -2.
    expect((await post("/sales", t, { amountPaid: 450, paymentMethod: "cash", items: [{ productId: a, quantity: 3, unitPrice: 150 }] })).status).toBe(201);
    const r = await post(`/stocktakes/${st}/approve`, t, {});
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ status: "approved", adjusted: 2 });
    expect(await stockOf(a)).toBe(15); // 17 - 2
    expect(await stockOf(b)).toBe(11); // 10 + 1
    expect(await stockOf(c)).toBe(5);
    expect((await get("/inventory", t)).body.data.some((m: any) => /STOCKTAKE/.test(m.reference ?? ""))).toBe(true);
  });

  it("cannot be approved, counted or cancelled twice", async () => {
    expect((await post(`/stocktakes/${st}/approve`, t, {})).status).toBe(409);
    expect((await put(`/stocktakes/${st}/count`, t, { productId: a, counted: 1 })).status).toBe(409);
    expect((await post(`/stocktakes/${st}/cancel`, t, {})).status).toBe(409);
    expect(await stockOf(a)).toBe(15);
  });

  it("counts by barcode, removes a line and cancels without touching stock", async () => {
    const { query } = await import("../support/db.js");
    await query(`update products set barcode = '6161100000017' where public_id = $1`, [b]);
    const s2 = (await post("/stocktakes", t, {})).body.data;
    expect(s2.name).toMatch(/Stock-take/);
    expect((await put(`/stocktakes/${s2.id}/count`, t, { code: "6161100000017", counted: 3 })).body.data.name).toBe("Beans 1kg");
    expect((await del(`/stocktakes/${s2.id}/lines/${b}`, t)).status).toBe(200);
    expect((await del(`/stocktakes/${s2.id}/lines/${b}`, t)).status).toBe(404);
    await put(`/stocktakes/${s2.id}/count`, t, { productId: b, counted: 0 });
    expect((await post(`/stocktakes/${s2.id}/cancel`, t, {})).status).toBe(200);
    expect(await stockOf(b)).toBe(11);
    expect((await get("/stocktakes", t)).body.data).toHaveLength(2);
  });
});
