import { describe, it, expect, beforeAll } from "vitest";
import { resetData, query } from "../support/db.js";
import { get, post } from "../support/http.js";
import { createProduct, createSupplier, registerTenant, stockOf, type Tenant } from "../support/seed.js";

describe("supplier returns", () => {
  let t: Tenant, other: Tenant, supplier: string, milk: string, sugar: string, noStock: string;

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Fresh Mart");
    other = await registerTenant("Other Mart");
    await query(`update businesses set modules = array_append(modules, 'supermarket') where id = $1`, [t.businessId]);
    supplier = (await createSupplier(t, "Brookside Dairy")).id;
    milk = (await createProduct(t, { name: "Milk 500ml", costPrice: 50, sellingPrice: 65, stockQuantity: 40 })).id;
    sugar = (await createProduct(t, { name: "Sugar 1kg", costPrice: 140, sellingPrice: 180, stockQuantity: 10 })).id;
    await query(`update suppliers set balance = 1000 where public_id = $1`, [supplier]);
    noStock = (await createProduct(t, { name: "Delivery fee", costPrice: 0, sellingPrice: 100, stockQuantity: 0, tracksStock: false } as never)).id;
  }, 60_000);

  it("takes stock out, records the value and lowers what is owed to the supplier", async () => {
    const r = await post("/supplier-returns", t, { supplierId: supplier, reason: "expired", note: "Past date", items: [{ productId: milk, quantity: 12 }, { productId: sugar, quantity: 2, unitCost: 150 }] });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ reason: "expired", supplierName: "Brookside Dairy", totalValue: "900.00", credited: true, creditApplied: "900.00", creditLeft: "0.00", itemCount: 2 });
    expect(await stockOf(milk)).toBe(28);
    expect(await stockOf(sugar)).toBe(8);
    const [mv] = await query<{ n: string }>(`select count(*)::text as n from inventory_movements where reference like 'SUPPLIER RETURN%' and type = 'OUT'`);
    expect(mv!.n).toBe("2");
    const sup = await get("/suppliers", t);
    expect(sup.body.data.find((s: { id: string }) => s.id === supplier).balance).toBe("100.00");
  });

  it("never pushes the balance below zero and reports the credit still owed", async () => {
    const r = await post("/supplier-returns", t, { supplierId: supplier, reason: "damaged", items: [{ productId: milk, quantity: 10 }] });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ totalValue: "500.00", creditApplied: "100.00", creditLeft: "400.00" });
    const sup = await get("/suppliers", t);
    expect(sup.body.data.find((s: { id: string }) => s.id === supplier).balance).toBe("0.00");
  });

  it("can return without touching the supplier balance", async () => {
    const r = await post("/supplier-returns", t, { supplierId: supplier, reason: "damaged", credit: "none", items: [{ productId: milk, quantity: 3 }] });
    expect(r.status).toBe(201);
    expect(r.body.data.credited).toBe(false);
    const sup = await get("/suppliers", t);
    expect(sup.body.data.find((s: { id: string }) => s.id === supplier).balance).toBe("0.00");
  });

  it("adds the same product up, lists returns and shows the lines", async () => {
    const before = await stockOf(milk);
    const r = await post("/supplier-returns", t, { supplierId: supplier, reason: "wrong_item", items: [{ productId: milk, quantity: 1 }, { productId: milk, quantity: 2 }] });
    expect(r.status).toBe(201);
    expect(r.body.data.items).toHaveLength(1);
    expect(r.body.data.items[0].quantity).toBe("3.000");
    expect(await stockOf(milk)).toBe(before - 3);
    const list = await get("/supplier-returns", t);
    expect(list.body.data.length).toBe(4);
    const one = await get(`/supplier-returns/${r.body.data.id}`, t);
    expect(one.status).toBe(200);
    expect(one.body.data.items[0].productName).toBe("Milk 500ml");
  });

  it("refuses more than is in stock and changes nothing", async () => {
    const stock = await stockOf(sugar);
    const r = await post("/supplier-returns", t, { supplierId: supplier, reason: "damaged", items: [{ productId: milk, quantity: 1 }, { productId: sugar, quantity: stock + 1 }] });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/Insufficient stock/);
    expect(await stockOf(sugar)).toBe(stock);
    const list = await get("/supplier-returns", t);
    expect(list.body.data.length).toBe(4);
  });

  it("rejects bad input and other businesses' data", async () => {
    expect((await post("/supplier-returns", t, { supplierId: supplier, reason: "bored", items: [{ productId: milk, quantity: 1 }] })).status).toBe(400);
    expect((await post("/supplier-returns", t, { supplierId: supplier, reason: "damaged", items: [] })).status).toBe(400);
    expect((await post("/supplier-returns", t, { supplierId: supplier, reason: "damaged", items: [{ productId: milk, quantity: 0 }] })).status).toBe(400);
    expect((await post("/supplier-returns", t, { supplierId: "nope", reason: "damaged", items: [{ productId: milk, quantity: 1 }] })).status).toBe(400);
    expect((await post("/supplier-returns", t, { supplierId: supplier, reason: "damaged", items: [{ productId: noStock, quantity: 1 }] })).status).toBe(400);
    expect((await post("/supplier-returns", other, { supplierId: supplier, reason: "damaged", items: [{ productId: milk, quantity: 1 }] })).status).toBe(403);
  });

  it("stays closed without the Supermarket pack", async () => {
    await query(`update businesses set modules = array_remove(modules, 'supermarket') where id = $1`, [t.businessId]);
    const r = await get("/supplier-returns", t);
    expect(r.status).toBe(403);
    expect(r.body.message).toMatch(/Supermarket pack/);
    await query(`update businesses set modules = array_append(modules, 'supermarket') where id = $1`, [t.businessId]);
  });
});
