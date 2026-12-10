import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { get, post, put, api } from "../support/http.js";
import { createProduct, registerTenant, stockOf, type Tenant } from "../support/seed.js";

describe("selling units: one stock item sold in several units", () => {
  let t: Tenant, other: Tenant, off: Tenant, cement: string, half: string, kilo: string, service: string;
  const products = async (who = t) => (await get("/products", who)).body.data as { id: string; name: string; stockQuantity: string | number; unitOf?: string; unitFactor?: string }[];
  const sell = (id: string, qty: number, price: number) => post("/sales", t, { items: [{ productId: id, quantity: qty, unitPrice: price }], paymentMethod: "cash", amountPaid: Math.round(qty * price * 100) / 100 });

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Hardware Hub");
    other = await registerTenant("Other Hardware");
    off = await registerTenant("No Units Hardware");
    await query(`update businesses set modules = array_append(modules, 'units') where id in ($1, $2)`, [t.businessId, other.businessId]);
    cement = (await createProduct(t, { name: "Cement 50kg", costPrice: 700, sellingPrice: 800, stockQuantity: 10 })).id;
    service = (await createProduct(t, { name: "Delivery", costPrice: 0, sellingPrice: 300, tracksStock: false } as never)).id;
  }, 60_000);

  it("is closed to a client without the Selling units module", async () => {
    const r = await get(`/units/product/${cement}`, off);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toContain("Selling units");
  });

  it("adds units with their own price and works out cost and how many the stock covers", async () => {
    const a = await post(`/units/product/${cement}`, t, { name: "Cement 50kg - half bag", factor: 0.5, price: 450, unit: "half bag", barcode: "HB-1" });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    const b = await post(`/units/product/${cement}`, t, { name: "Cement per kg", factor: 0.02, price: 25, unit: "kg" });
    expect(b.status).toBe(201);
    const list = (await get(`/units/product/${cement}`, t)).body.data;
    expect(list.product.name).toBe("Cement 50kg");
    expect(list.units).toHaveLength(2);
    const h = list.units.find((u: { name: string }) => u.name.includes("half"));
    const k = list.units.find((u: { name: string }) => u.name.includes("per kg"));
    expect(h).toMatchObject({ price: "450.00", factor: "0.500", available: "20.000", costPerUnit: "350.00", unit: "half bag" });
    expect(k).toMatchObject({ price: "25.00", factor: "0.020", available: "500.000", costPerUnit: "14.00" });
    half = h.id; kilo = k.id;
  });

  it("shows unit products in the product list with the parent's stock expressed in units", async () => {
    const list = await products();
    const h = list.find((p) => p.id === half)!;
    expect(Number(h.stockQuantity)).toBe(20);
    expect(h.unitOf).toBe(cement);
    expect(Number(list.find((p) => p.id === cement)!.stockQuantity)).toBe(10);
  });

  it("selling units takes the right amount off the parent's stock", async () => {
    const r = await sell(half, 3, 450);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await stockOf(cement)).toBe(8.5);
    const k = await sell(kilo, 5, 25); // 5 kg = 0.1 bag
    expect(k.status, JSON.stringify(k.body)).toBe(201);
    expect(await stockOf(cement)).toBe(8.4);
    const list = await products();
    expect(Number(list.find((p) => p.id === half)!.stockQuantity)).toBeCloseTo(16.8, 3);
    expect(Number(list.find((p) => p.id === kilo)!.stockQuantity)).toBeCloseTo(420, 3);
  });

  it("costs the sale from the parent's cost price so profit reports are right", async () => {
    const [row] = await query<{ cost: string }>(`select si.cost_price::text as cost from sale_items si join products p on p.id = si.product_id where p.public_id = $1::uuid order by si.id limit 1`, [half]);
    expect(row!.cost).toBe("350.00");
  });

  it("refuses to sell more units than the parent's stock covers, and changes nothing", async () => {
    const before = await stockOf(cement);
    const r = await sell(half, 17, 450); // only 16.8 half bags left
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain("Cement 50kg");
    expect(await stockOf(cement)).toBe(before);
    expect((await sell(half, 16, 450)).status).toBe(201);
    expect(await stockOf(cement)).toBeCloseTo(0.4, 3);
  });

  it("a voided sale gives the parent's stock back", async () => {
    const s = await sell(kilo, 10, 25);
    expect(s.status).toBe(201);
    const after = await stockOf(cement);
    const v = await post(`/sales/${s.body.data.id}/void`, t, { reason: "Wrong item", refundMethod: "cash" });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(await stockOf(cement)).toBeCloseTo(after + 0.2, 3);
  });

  it("edits a unit's price, size and name, and archives a unit without losing history", async () => {
    const u = await put(`/units/${half}`, t, { price: 480, factor: 0.5, name: "Cement half bag" });
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    expect(u.body.data.units.find((x: { id: string }) => x.id === half)).toMatchObject({ price: "480.00", name: "Cement half bag" });
    const d = await api("DELETE", `/units/${kilo}`, { session: t });
    expect(d.status).toBe(200);
    expect(d.body.data.units).toHaveLength(1);
    expect((await products()).find((p) => p.id === kilo)).toBeUndefined();
  });

  it("rejects bad input, units of units, products without stock and other businesses' products", async () => {
    expect((await post(`/units/product/${cement}`, t, { name: "Bad", factor: 0, price: 10 })).status).toBe(400);
    expect((await post(`/units/product/${cement}`, t, { name: "Bad", factor: 0.0001, price: 10 })).status).toBe(400);
    expect((await post(`/units/product/${cement}`, t, { name: " ", factor: 1, price: 10 })).status).toBe(400);
    expect((await post(`/units/product/${cement}`, t, { name: "Bad", factor: 1, price: -5 })).status).toBe(400);
    expect((await post(`/units/product/${half}`, t, { name: "Quarter of a half", factor: 0.5, price: 10 })).status).toBe(400);
    expect((await post(`/units/product/${service}`, t, { name: "Bit of delivery", factor: 0.5, price: 10 })).status).toBe(400);
    expect((await post(`/units/product/${cement}`, t, { name: "Dup", factor: 1, price: 10, barcode: "HB-1" })).status).toBe(409);
    expect((await get(`/units/product/${cement}`, other)).status).toBe(404);
    expect((await put(`/units/${half}`, other, { price: 1 })).status).toBe(404);
    expect((await api("DELETE", `/units/${half}`, { session: other })).status).toBe(404);
  });
});
