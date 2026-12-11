import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { api, del, get, post, put } from "../support/http.js";
import { addEmployee, createCustomer, createProduct, registerTenant, type Tenant } from "../support/seed.js";

describe("hardware pack: sites, delivery notes, margins, locations", () => {
  let t: Tenant, other: Tenant, off: Tenant, cashier: Tenant;
  let cement: string, paint: string, mwangi: { id: string }, njoroge: { id: string };
  const sell = (cust: string | null, items: [string, number, number][], paid: number, extra: object = {}) =>
    post("/sales", t, { ...(cust && { customerId: cust }), items: items.map(([productId, quantity, unitPrice]) => ({ productId, quantity, unitPrice })), paymentMethod: "cash", amountPaid: paid, ...extra });

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Builders Hardware");
    other = await registerTenant("Other Hardware");
    off = await registerTenant("No Hardware Shop");
    await query(`update businesses set modules = array_append(modules, 'hardware') where id in ($1, $2)`, [t.businessId, other.businessId]);
    cement = (await createProduct(t, { name: "Cement 50kg", costPrice: 700, sellingPrice: 900, stockQuantity: 500 })).id;
    paint = (await createProduct(t, { name: "Paint 4L", costPrice: 1200, sellingPrice: 1500, stockQuantity: 100 })).id;
    mwangi = await createCustomer(t, "Mwangi Contractors", "0711000111");
    njoroge = await createCustomer(t, "Njoroge Builders", "0722000222");
    cashier = await addEmployee(t, "Cashier");
  }, 60_000);

  it("is closed to a client without the Hardware pack", async () => {
    const r = await get("/hardware/sites", off);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toContain("Hardware pack");
  });

  it("creates sites, refusing duplicates and bad limits, and keeps businesses apart", async () => {
    const a = await post("/hardware/sites", t, { customerId: mwangi.id, name: "Kilimani Apartments", address: "Kilimani, Nairobi", contactName: "Peter", contactPhone: "0700111222", creditLimit: 10000 });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.data).toMatchObject({ name: "Kilimani Apartments", creditLimit: "10000.00", owed: "0.00", customerName: "Mwangi Contractors" });
    expect((await post("/hardware/sites", t, { customerId: mwangi.id, name: "kilimani apartments" })).status).toBe(409);
    expect((await post("/hardware/sites", t, { customerId: mwangi.id, name: "Bad", creditLimit: -5 })).status).toBe(400);
    expect((await post("/hardware/sites", t, { customerId: mwangi.id, name: "" })).status).toBe(400);
    expect((await post("/hardware/sites", other, { customerId: mwangi.id, name: "Stolen" })).status).toBe(404);
    expect((await get("/hardware/sites", other)).body.data).toEqual([]);
    expect((await post("/hardware/sites", cashier, { customerId: mwangi.id, name: "Cashier site" })).status).toBe(403);
  });

  it("tags a sale to a site, enforces the site's credit limit and shows what it owes", async () => {
    const site = (await get("/hardware/sites", t)).body.data[0];
    const ok = await sell(mwangi.id, [[cement, 5, 900]], 0, { siteId: site.id }); // 4500 owed
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const ok2 = await sell(mwangi.id, [[cement, 5, 900]], 0, { siteId: site.id }); // 9000 owed
    expect(ok2.status).toBe(201);
    const over = await sell(mwangi.id, [[cement, 2, 900]], 0, { siteId: site.id }); // would be 10800 > 10000
    expect(over.status).toBe(400);
    expect(JSON.stringify(over.body)).toContain("over its credit limit");
    const part = await sell(mwangi.id, [[cement, 2, 900]], 800, { siteId: site.id }); // only 1000 more owed => 10000 exactly
    expect(part.status, JSON.stringify(part.body)).toBe(201);
    const after = (await get("/hardware/sites", t)).body.data[0];
    expect(after).toMatchObject({ owed: "10000.00", salesCount: 3, overLimit: false });
    const st = await get(`/hardware/sites/${site.id}/statement`, t);
    expect(st.body.data.sales).toHaveLength(3);
    expect(st.body.data.sales.map((s: { balance: string }) => s.balance).sort()).toEqual(["1000.00", "4500.00", "4500.00"]);
  });

  it("refuses a site that belongs to another customer, or a sale with no customer", async () => {
    const site = (await get("/hardware/sites", t)).body.data[0];
    expect((await sell(njoroge.id, [[cement, 1, 900]], 900, { siteId: site.id })).status).toBe(400);
    expect((await sell(null, [[cement, 1, 900]], 900, { siteId: site.id })).status).toBe(400);
    expect((await sell(mwangi.id, [[cement, 1, 900]], 900, { siteId: "not-an-id" })).status).toBe(400);
    expect((await sell(mwangi.id, [[cement, 1, 900]], 900, { siteId: "00000000-0000-4000-8000-000000000000" })).status).toBe(404);
  });

  it("a voided sale stops counting against the site", async () => {
    const site = (await get("/hardware/sites", t)).body.data[0];
    const s = await sell(mwangi.id, [[cement, 1, 900]], 900, { siteId: site.id });
    expect(s.status).toBe(201);
    await query(`update sales set status = 'voided' where public_id = $1::uuid`, [s.body.data.id]);
    expect((await get("/hardware/sites", t)).body.data[0].owed).toBe("10000.00");
  });

  it("changes and archives a site", async () => {
    const site = (await get("/hardware/sites", t)).body.data[0];
    const u = await put(`/hardware/sites/${site.id}`, t, { name: "Kilimani Phase 1", creditLimit: 20000 });
    expect(u.body.data).toMatchObject({ name: "Kilimani Phase 1", creditLimit: "20000.00" });
    const n = await post("/hardware/sites", t, { customerId: njoroge.id, name: "Karen Villa" });
    expect((await del(`/hardware/sites/${n.body.data.id}`, t)).status).toBe(200);
    const left = (await get("/hardware/sites", t)).body.data;
    expect(left.map((x: { name: string }) => x.name)).toEqual(["Kilimani Phase 1"]);
  });

  it("makes numbered delivery notes with a charge, and shows the balance on delivery", async () => {
    const sale = await sell(mwangi.id, [[cement, 10, 900], [paint, 2, 1500]], 5000);
    expect(sale.status).toBe(201); // total 12000, paid 5000, balance 7000
    const search = await get(`/hardware/deliveries/sales?q=${encodeURIComponent(sale.body.data.receiptNumber)}`, t);
    expect(search.body.data[0].id).toBe(sale.body.data.id);
    const n1 = await post("/hardware/deliveries", t, { saleId: sale.body.data.id, deliverTo: "Kilimani site gate B", driver: "Joseph", vehicle: "KDA 123A", deliveryCharge: 500 });
    expect(n1.status, JSON.stringify(n1.body)).toBe(201);
    expect(n1.body.data).toMatchObject({ number: "DN-00001", status: "pending", deliveryCharge: "500.00", balanceOnDelivery: "7500.00", customerName: "Mwangi Contractors" });
    expect(n1.body.data.items.map((i: { name: string; quantity: string }) => `${i.name} x${Number(i.quantity)}`)).toEqual(["Cement 50kg x10", "Paint 4L x2"]);
    const n2 = await post("/hardware/deliveries", t, { saleId: sale.body.data.id });
    expect(n2.body.data.number).toBe("DN-00002");
    expect((await post("/hardware/deliveries", t, { saleId: "00000000-0000-4000-8000-000000000000" })).status).toBe(404);
    expect((await post("/hardware/deliveries", t, { saleId: sale.body.data.id, deliveryCharge: -1 })).status).toBe(400);
    expect((await post("/hardware/deliveries", other, { saleId: sale.body.data.id })).status).toBe(404);
    const done = await post(`/hardware/deliveries/${n1.body.data.id}/delivered`, t, { receivedBy: "Peter, site foreman" });
    expect(done.body.data).toMatchObject({ status: "delivered", receivedBy: "Peter, site foreman", balanceOnDelivery: "7000.00" });
    expect((await post(`/hardware/deliveries/${n1.body.data.id}/delivered`, t, { receivedBy: "Again" })).status).toBe(404);
    expect((await post(`/hardware/deliveries/${n2.body.data.id}/delivered`, t, {})).status).toBe(400);
    expect((await get("/hardware/deliveries", t)).body.data).toHaveLength(2);
    expect((await get("/hardware/deliveries", other)).body.data).toHaveLength(0);
  });

  it("does not deliver a voided sale", async () => {
    const s = await sell(mwangi.id, [[cement, 1, 900]], 900);
    await query(`update sales set status = 'voided' where public_id = $1::uuid`, [s.body.data.id]);
    expect((await post("/hardware/deliveries", t, { saleId: s.body.data.id })).status).toBe(400);
  });

  it("shows profit by product family", async () => {
    await put("/hardware/locations", t, { productIds: [], location: "x" }).catch(() => null);
    const cats = await post("/categories", t, { name: "Cement & sand" });
    const catId = cats.body.data?.id as string | undefined;
    if (catId) await query(`update products set category_id = (select id from categories where public_id = $1::uuid) where public_id = $2::uuid`, [catId, cement]);
    const m = await get("/hardware/margins", t);
    expect(m.status).toBe(200);
    const fam = m.body.data.find((r: { family: string }) => r.family === (catId ? "Cement & sand" : "No category"));
    expect(fam).toBeTruthy();
    expect(Number(fam.revenue)).toBeGreaterThan(0);
    expect(Number(fam.cost)).toBeGreaterThan(0);
    expect(Number(fam.profit)).toBeCloseTo(Number(fam.revenue) - Number(fam.cost), 1);
    expect(fam.marginPercent).toBeGreaterThan(0);
    const none = await get("/hardware/margins?from=2020-01-01&to=2020-01-02", t);
    expect(none.body.data).toEqual([]);
  });

  it("sets and clears shelf locations in bulk", async () => {
    expect((await put("/hardware/locations", t, { productIds: [cement, paint], location: "Yard A" })).body.data.updated).toBe(2);
    let list = (await get("/hardware/locations", t)).body.data;
    expect(list.find((p: { name: string }) => p.name === "Cement 50kg").location).toBe("Yard A");
    await put("/hardware/locations", t, { productIds: [paint], location: "Shelf 3" });
    await put("/hardware/locations", t, { productIds: [cement], location: "" });
    list = (await get("/hardware/locations", t)).body.data;
    expect(list.find((p: { name: string }) => p.name === "Cement 50kg").location).toBeNull();
    expect(list.find((p: { name: string }) => p.name === "Paint 4L").location).toBe("Shelf 3");
    expect((await put("/hardware/locations", t, { productIds: [], location: "x" })).status).toBe(400);
    expect((await put("/hardware/locations", t, { productIds: [cement], location: "y".repeat(61) })).status).toBe(400);
    expect((await put("/hardware/locations", other, { productIds: [paint], location: "Stolen" })).body.data.updated).toBe(1); // matches none of its own
    expect((await get("/hardware/locations", t)).body.data.find((p: { name: string }) => p.name === "Paint 4L").location).toBe("Shelf 3");
  });
});
