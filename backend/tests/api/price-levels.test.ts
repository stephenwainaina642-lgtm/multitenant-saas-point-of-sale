import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { api, get, post, put } from "../support/http.js";
import { addEmployee, createCustomer, createProduct, registerTenant, type Tenant } from "../support/seed.js";

const line = (productId: string, quantity: number, unitPrice: number, discount?: number) => ({ productId, quantity, unitPrice, ...(discount !== undefined && { discount }) });

describe("price levels and the minimum-margin floor", () => {
  let t: Tenant, other: Tenant, off: Tenant, cashier: Tenant, cement: string, nails: string, paint: string, wholesale: { id: string }, contractor: { id: string };
  let contractorCust: { id: string }, plain: { id: string };
  const levels = async () => (await get("/price-levels", t)).body.data;

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Hardware Hub");
    other = await registerTenant("Other Hardware");
    off = await registerTenant("No Levels Hardware");
    await query(`update businesses set modules = array_append(modules, 'pricelevels') where id in ($1, $2)`, [t.businessId, other.businessId]);
    cement = (await createProduct(t, { name: "Cement 50kg", costPrice: 700, sellingPrice: 800, stockQuantity: 500 })).id;
    nails = (await createProduct(t, { name: "Nails 4in 1kg", costPrice: 150, sellingPrice: 200, stockQuantity: 500 })).id;
    paint = (await createProduct(t, { name: "Paint 4L", costPrice: 1200, sellingPrice: 1800, stockQuantity: 100 })).id;
    contractorCust = await createCustomer(t, "Juma Builders", "0711000111");
    plain = await createCustomer(t, "Walk-in Wanjiru");
    cashier = await addEmployee(t, "Cashier");
  }, 60_000);

  it("is closed to a client without the Price levels module", async () => {
    const r = await get("/price-levels", off);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toContain("Price levels");
  });

  it("creates levels, refuses duplicate names and bad percents", async () => {
    const a = await post("/price-levels", t, { name: "Contractor", discountPercent: 5 });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    contractor = a.body.data;
    expect(contractor).toMatchObject({ name: "Contractor", discountPercent: "5.00", customers: 0, overrides: 0 });
    wholesale = (await post("/price-levels", t, { name: "Wholesale", discountPercent: 10 })).body.data;
    expect((await post("/price-levels", t, { name: "Contractor", discountPercent: 1 })).status).toBe(409);
    expect((await post("/price-levels", t, { name: "Bad", discountPercent: 101 })).status).toBe(400);
    expect((await post("/price-levels", t, { name: " ", discountPercent: 1 })).status).toBe(400);
    expect((await levels()).levels.map((l: { name: string }) => l.name)).toEqual(["Contractor", "Wholesale"]);
  });

  it("works out a customer's prices: product price overrides the percent off, normal-price items are left out", async () => {
    const asg = await put(`/price-levels/customer/${contractorCust.id}`, t, { levelId: contractor.id });
    expect(asg.status).toBe(200);
    const ov = await put(`/price-levels/${contractor.id}/prices`, t, { prices: [{ productId: cement, price: 760 }, { productId: paint, price: null }] });
    expect(ov.status, JSON.stringify(ov.body)).toBe(200);
    expect(ov.body.data.prices).toHaveLength(1);
    const r = await get(`/price-levels/for-customer/${contractorCust.id}`, t);
    expect(r.status).toBe(200);
    expect(r.body.data.level.name).toBe("Contractor");
    expect(r.body.data.prices[cement]).toBe("760.00"); // own price
    expect(r.body.data.prices[nails]).toBe("190.00");  // 5% off 200
    expect(r.body.data.prices[paint]).toBe("1710.00"); // 5% off 1800
    const none = await get(`/price-levels/for-customer/${plain.id}`, t);
    expect(none.body.data).toEqual({ level: null, prices: {} });
    const list = await levels();
    expect(list.levels.find((l: { name: string }) => l.name === "Contractor")).toMatchObject({ customers: 1, overrides: 1 });
  });

  it("lists customers with their level for bulk assignment", async () => {
    const r = await get("/price-levels/customers", t);
    expect(r.status).toBe(200);
    expect(r.body.data.find((c: { name: string }) => c.name === "Juma Builders").levelId).toBe(contractor.id);
    expect(r.body.data.find((c: { name: string }) => c.name === "Walk-in Wanjiru").levelId).toBeNull();
    expect((await get("/price-levels/customers", other)).body.data).toEqual([]);
  });

  it("clears a customer's level and falls back to normal prices when a level is deleted", async () => {
    const c2 = await createCustomer(t, "Temp Customer");
    await put(`/price-levels/customer/${c2.id}`, t, { levelId: wholesale.id });
    expect((await get(`/price-levels/for-customer/${c2.id}`, t)).body.data.level.name).toBe("Wholesale");
    expect((await api("DELETE", `/price-levels/${wholesale.id}`, { session: t })).status).toBe(200);
    expect((await get(`/price-levels/for-customer/${c2.id}`, t)).body.data.level).toBeNull();
    wholesale = (await post("/price-levels", t, { name: "Wholesale", discountPercent: 10 })).body.data;
  });

  it("never shows or changes another business's levels or customers", async () => {
    expect((await put(`/price-levels/${contractor.id}`, other, { name: "Hacked" })).status).toBe(404);
    expect((await get(`/price-levels/${contractor.id}/prices`, other)).status).toBe(404);
    expect((await put(`/price-levels/customer/${contractorCust.id}`, other, { levelId: null })).status).toBe(404);
    expect((await get(`/price-levels/for-customer/${contractorCust.id}`, other)).status).toBe(404);
    expect((await put(`/price-levels/${contractor.id}/prices`, other, { prices: [{ productId: cement, price: 1 }] })).status).toBe(404);
    expect((await get("/price-levels", other)).body.data.levels).toEqual([]);
  });

  it("the margin floor stops a cashier but not a manager, and counts discounts", async () => {
    const set = await put("/price-levels/margin", t, { minMarginPercent: 10 });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.data.minMarginPercent).toBe("10.00");
    // cement cost 700 -> must net at least 770
    const ok = await post("/sales", cashier, { items: [line(cement, 1, 800)], paymentMethod: "cash", amountPaid: 800 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const low = await post("/sales", cashier, { items: [line(cement, 1, 800, 50)], paymentMethod: "cash", amountPaid: 750 }); // 750 < 770
    expect(low.status).toBe(403);
    expect(JSON.stringify(low.body)).toContain("minimum margin of 10%");
    const viaSaleDiscount = await post("/sales", cashier, { items: [line(cement, 2, 800)], discount: 100, paymentMethod: "cash", amountPaid: 1500 }); // 750 each
    expect(viaSaleDiscount.status).toBe(403);
    const exact = await post("/sales", cashier, { items: [line(cement, 1, 800, 30)], paymentMethod: "cash", amountPaid: 770 }); // exactly 770
    expect(exact.status, JSON.stringify(exact.body)).toBe(201);
    const manager = await addEmployee(t, "Manager");
    const m = await post("/sales", manager, { items: [line(cement, 1, 800, 100)], paymentMethod: "cash", amountPaid: 700 });
    expect(m.status, JSON.stringify(m.body)).toBe(201);
    const owner = await post("/sales", t, { items: [line(cement, 1, 800, 200)], paymentMethod: "cash", amountPaid: 600 });
    expect(owner.status).toBe(201);
  });

  it("lets the till check a basket against the floor before saving it", async () => {
    await put("/price-levels/margin", t, { minMarginPercent: 10 });
    const bad = await post("/price-levels/check", cashier, { items: [line(cement, 1, 800)], discount: 100 });
    expect(bad.status).toBe(403);
    expect(JSON.stringify(bad.body)).toContain("Cement 50kg");
    const good = await post("/price-levels/check", cashier, { items: [line(cement, 1, 800)], discount: 20 });
    expect(good.status, JSON.stringify(good.body)).toBe(200);
    expect((await post("/price-levels/check", cashier, { items: [] })).status).toBe(400);
  });

  it("the floor is off by default, can be switched off and needs the module", async () => {
    expect((await put("/price-levels/margin", t, { minMarginPercent: "" })).body.data.minMarginPercent).toBeNull();
    const free = await post("/sales", cashier, { items: [line(cement, 1, 800, 200)], paymentMethod: "cash", amountPaid: 600 });
    expect(free.status).toBe(201);
    expect((await put("/price-levels/margin", t, { minMarginPercent: -1 })).status).toBe(400);
    expect((await put("/price-levels/margin", cashier, { minMarginPercent: 5 })).status).toBe(403); // needs settings.manage
    // module removed: a leftover floor is ignored
    await put("/price-levels/margin", t, { minMarginPercent: 50 });
    await query(`update businesses set modules = array_remove(modules, 'pricelevels') where id = $1`, [t.businessId]);
    const ignored = await post("/sales", cashier, { items: [line(cement, 1, 800, 200)], paymentMethod: "cash", amountPaid: 600 });
    expect(ignored.status).toBe(201);
    await query(`update businesses set modules = array_append(modules, 'pricelevels') where id = $1`, [t.businessId]);
  });

  it("takes VAT out before checking the floor when prices include VAT", async () => {
    await put("/price-levels/margin", t, { minMarginPercent: 10 });
    await query(`update businesses set vat_registered = true, vat_rate = 16, prices_include_vat = true where id = $1`, [t.businessId]);
    // 800 incl. VAT is 689.66 net, under the 770 needed: blocked although 800 > 770
    const r = await post("/sales", cashier, { items: [line(cement, 1, 800)], paymentMethod: "cash", amountPaid: 800 });
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    // at a catalogue price of 900 incl. VAT the net is 775.86, above the 770 needed
    await query(`update products set selling_price = 900 where public_id = $1::uuid`, [cement]);
    const fine = await post("/sales", cashier, { items: [line(cement, 1, 900)], paymentMethod: "cash", amountPaid: 900 });
    expect(fine.status, JSON.stringify(fine.body)).toBe(201);
    await query(`update businesses set vat_registered = false, prices_include_vat = false where id = $1`, [t.businessId]);
  });
});
