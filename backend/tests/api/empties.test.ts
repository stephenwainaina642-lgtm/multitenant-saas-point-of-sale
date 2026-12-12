import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { get, post, put, del } from "../support/http.js";
import { addEmployee, createProduct, registerTenant, type Tenant } from "../support/seed.js";

describe("returnable empties", () => {
  let t: Tenant, other: Tenant, off: Tenant, cashier: Tenant;
  let beer: string, crate: string, bottle: string;
  const sale = (who: Tenant, extra: object = {}, paid = 1000) =>
    post("/sales", who, { items: [{ productId: beer, quantity: 1, unitPrice: 1000 }], paymentMethod: "cash", amountPaid: paid, ...extra });

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Bottle Store");
    other = await registerTenant("Other Store");
    off = await registerTenant("No Liquor Store");
    await query(`update businesses set modules = array_append(modules, 'liquor') where id in ($1, $2)`, [t.businessId, other.businessId]);
    beer = (await createProduct(t, { name: "Beer crate", costPrice: 700, sellingPrice: 1000, stockQuantity: 20 })).id;
    cashier = await addEmployee(t, "Cashier");
    crate = (await post("/liquor/empties", t, { name: "Beer crate", depositAmount: 300 })).body.data.id;
    bottle = (await post("/liquor/empties", t, { name: "Bottle", depositAmount: 20 })).body.data.id;
  }, 60_000);

  it("is closed to a client without the Wines & spirits pack", async () => {
    expect((await get("/liquor/empties", off)).status).toBe(403);
  });

  it("lists, renames and rejects a duplicate name", async () => {
    expect((await get("/liquor/empties", t)).body.data).toHaveLength(2);
    expect((await post("/liquor/empties", t, { name: "bottle", depositAmount: 5 })).status).toBe(409);
    const r = await put(`/liquor/empties/${bottle}`, t, { name: "Beer bottle", depositAmount: 25 });
    expect(r.body.data).toMatchObject({ name: "Beer bottle", depositAmount: "25.00", stock: 0 });
    expect((await post("/liquor/empties", t, { name: "x", depositAmount: -1 })).status).toBe(400);
  });

  it("a customer returning empties with a sale gets the deposit off and the stock goes up", async () => {
    const r = await sale(t, { empties: [{ id: crate, qty: 1 }, { id: bottle, qty: 4 }] }, 600);
    expect(r.status).toBe(201);
    expect(Number(r.body.data.discount)).toBe(400); // 300 + 4 x 25
    expect(Number(r.body.data.total)).toBe(600);
    const list = (await get("/liquor/empties", t)).body.data;
    expect(list.find((e: { id: string }) => e.id === crate).stock).toBe(1);
    expect(list.find((e: { id: string }) => e.id === bottle)).toMatchObject({ stock: 4, heldValue: "100.00" });
  });

  it("refuses unknown empties, other businesses' empties and bad counts, and the sale does not happen", async () => {
    const before = (await query<{ n: string }>(`select count(*)::text as n from sales where business_id = $1`, [t.businessId]))[0]!.n;
    const otherCrate = (await post("/liquor/empties", other, { name: "Crate", depositAmount: 300 })).body.data.id;
    expect((await sale(t, { empties: [{ id: otherCrate, qty: 1 }] })).status).toBe(404);
    expect((await sale(t, { empties: [{ id: crate, qty: 0 }] })).status).toBe(400);
    expect((await sale(t, { empties: [{ id: crate, qty: 1 }, { id: crate, qty: 1 }] })).status).toBe(400);
    expect((await sale(t, { empties: [{ id: crate, qty: 5 }] })).status).toBe(400); // refund of 1,500 on a 1,000 sale
    const after = (await query<{ n: string }>(`select count(*)::text as n from sales where business_id = $1`, [t.businessId]))[0]!.n;
    expect(after).toBe(before);
    expect((await get("/liquor/empties", t)).body.data.find((e: { id: string }) => e.id === crate).stock).toBe(1);
  });

  it("a cashier can return empties on a sale but cannot manage or adjust them", async () => {
    expect((await get("/liquor/empties", cashier)).status).toBe(200);
    expect((await post("/liquor/empties", cashier, { name: "Hack", depositAmount: 1 })).status).toBe(403);
    expect((await post(`/liquor/empties/${crate}/move`, cashier, { kind: "adjustment", quantity: 5 })).status).toBe(403);
  });

  it("sending empties back to the distributor lowers the stock and cannot go below zero", async () => {
    await post(`/liquor/empties/${crate}/move`, t, { kind: "customer_return", quantity: 9, note: "Walk-in return" });
    let r = await post(`/liquor/empties/${crate}/move`, t, { kind: "supplier_return", quantity: 4, note: "Distributor pickup" });
    expect(r.body.data.stock).toBe(6);
    r = await post(`/liquor/empties/${crate}/move`, t, { kind: "supplier_return", quantity: 7 });
    expect(r.status).toBe(409);
    r = await post(`/liquor/empties/${crate}/move`, t, { kind: "adjustment", quantity: -2, note: "Broken" });
    expect(r.body.data.stock).toBe(4);
    expect((await post(`/liquor/empties/${crate}/move`, t, { kind: "adjustment", quantity: 0 })).status).toBe(400);
    expect((await post(`/liquor/empties/${crate}/move`, t, { kind: "supplier_return", quantity: -3 })).status).toBe(400);
    const moves = (await get("/liquor/empties/movements", t)).body.data;
    expect(moves.length).toBeGreaterThanOrEqual(5);
    expect(moves[0]).toMatchObject({ name: "Beer crate", kind: "adjustment", change: -2 });
  });

  it("the margin floor ignores the deposit refund", async () => {
    await query(`update businesses set modules = array_append(modules, 'pricelevels'), min_margin_percent = 20 where id = $1`, [t.businessId]);
    // Cost 700, sold at 1,000: a 30% margin. A 300 deposit refund would drop it to 0% if it counted.
    const ok = await sale(cashier, { empties: [{ id: crate, qty: 1 }] }, 700);
    expect(ok.status).toBe(201);
  });

  it("removing empties keeps the history", async () => {
    expect((await del(`/liquor/empties/${bottle}`, t)).status).toBe(200);
    expect((await get("/liquor/empties", t)).body.data).toHaveLength(1);
    const [n] = await query<{ n: string }>(`select count(*)::text as n from empty_movements where empty_type_id = (select id from empty_types where public_id = $1::uuid)`, [bottle]);
    expect(Number(n!.n)).toBeGreaterThan(0);
  });
});
