import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { api, get, post, put } from "../support/http.js";
import { addEmployee, createProduct, registerTenant, stockOf, type Tenant } from "../support/seed.js";
import { insideHours, nairobiNow } from "../../src/liquor/liquor.service.js";

const hhmm = (m: number) => `${String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, "0")}:${String((((m % 1440) + 1440) % 1440) % 60).padStart(2, "0")}`;

describe("wines & spirits pack", () => {
  let t: Tenant, other: Tenant, off: Tenant, cashier: Tenant, manager: Tenant;
  let whisky: string, soda: string, tot: string, plain: string;
  const price = (id: string) => (id === soda ? 100 : id === tot ? 150 : 3000);
  const sale = (who: Tenant, items: string[], extra: object = {}) =>
    post("/sales", who, { items: items.map((id) => ({ productId: id, quantity: 1, unitPrice: price(id) })), paymentMethod: "cash", amountPaid: items.reduce((n, id) => n + price(id), 0), ...extra });

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Spirits Corner");
    other = await registerTenant("Other Spirits");
    off = await registerTenant("No Liquor Shop");
    await query(`update businesses set modules = array_append(modules, 'liquor') where id in ($1, $2)`, [t.businessId, other.businessId]);
    whisky = (await createProduct(t, { name: "Whisky 750ml", costPrice: 2200, sellingPrice: 3000, stockQuantity: 10 })).id;
    soda = (await createProduct(t, { name: "Soda 500ml", costPrice: 60, sellingPrice: 100, stockQuantity: 100 })).id;
    tot = (await createProduct(t, { name: "Whisky tot 25ml", costPrice: 73, sellingPrice: 150, stockQuantity: 0 })).id;
    plain = (await createProduct(t, { name: "Plain item", costPrice: 10, sellingPrice: 20, stockQuantity: 10 })).id;
    cashier = await addEmployee(t, "Cashier");
    manager = await addEmployee(t, "Manager");
  }, 60_000);

  it("is closed to a client without the Wines & spirits pack", async () => {
    const r = await get("/liquor/settings", off);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toContain("Wines & spirits pack");
  });

  it("works out selling hours, including a window that runs past midnight", () => {
    expect(insideHours("08:00", "23:00", 12 * 60)).toBe(true);
    expect(insideHours("08:00", "23:00", 23 * 60 + 30)).toBe(false);
    expect(insideHours("08:00", "23:00", 7 * 60 + 59)).toBe(false);
    expect(insideHours("17:00", "02:00", 23 * 60)).toBe(true);
    expect(insideHours("17:00", "02:00", 1 * 60)).toBe(true);
    expect(insideHours("17:00", "02:00", 10 * 60)).toBe(false);
    expect(insideHours("00:00", "00:00", 3 * 60)).toBe(true);
  });

  it("starts with sensible defaults and saves rules, refusing bad ones", async () => {
    const d = await get("/liquor/settings", t);
    expect(d.body.data).toMatchObject({ ageCheck: true, minAge: 18, hoursMode: "off", licenceNumber: null, licenceDaysLeft: null });
    const exp = new Date(Date.now() + 20 * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });
    const s = await put("/liquor/settings", t, { minAge: 21, licenceNumber: "NRB/2027/0042", licenceExpiry: exp });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.data).toMatchObject({ minAge: 21, licenceNumber: "NRB/2027/0042", licenceExpiry: exp });
    expect(s.body.data.licenceDaysLeft).toBeGreaterThanOrEqual(19);
    expect(s.body.data.licenceDaysLeft).toBeLessThanOrEqual(21);
    expect((await put("/liquor/settings", t, { minAge: 12 })).status).toBe(400);
    expect((await put("/liquor/settings", t, { hoursMode: "sometimes" })).status).toBe(400);
    expect((await put("/liquor/settings", t, { openTime: "8am" })).status).toBe(400);
    expect((await put("/liquor/settings", t, { licenceExpiry: "June 2027" })).status).toBe(400);
    expect((await put("/liquor/settings", cashier, { minAge: 18 })).status).toBe(403); // needs settings.manage
    await put("/liquor/settings", t, { minAge: 18 });
  });

  it("flags alcohol items, and the product list shows the flag", async () => {
    const r = await put("/liquor/products", t, { productIds: [whisky, tot], isAlcohol: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.updated).toBe(2);
    const list = (await get("/products", t)).body.data as { id: string; isAlcohol?: boolean }[];
    expect(list.find((p) => p.id === whisky)!.isAlcohol).toBe(true);
    expect(list.find((p) => p.id === soda)!.isAlcohol).toBeUndefined();
    const mine = (await get("/liquor/products", t)).body.data as { id: string; isAlcohol: boolean }[];
    expect(mine.filter((p) => p.isAlcohol).map((p) => p.id).sort()).toEqual([whisky, tot].sort());
    expect((await put("/liquor/products", t, { productIds: [] })).status).toBe(400);
    expect((await put("/liquor/products", other, { productIds: [soda], isAlcohol: true })).body.data.updated).toBe(0);
  });

  it("asks for the age check on alcohol, records who confirmed it, and leaves other sales alone", async () => {
    const no = await sale(cashier, [whisky]);
    expect(no.status).toBe(400);
    expect(JSON.stringify(no.body)).toContain("18 or older");
    expect(await stockOf(whisky)).toBe(10);
    const yes = await sale(cashier, [whisky], { ageConfirmed: true });
    expect(yes.status, JSON.stringify(yes.body)).toBe(201);
    const [chk] = await query<{ min_age: number; confirmed_by: string | null }>(`select c.min_age, c.confirmed_by::text from sale_age_checks c join sales s on s.id = c.sale_id where s.public_id = $1::uuid`, [yes.body.data.id]);
    expect(chk).toMatchObject({ min_age: 18 });
    expect(chk!.confirmed_by).not.toBeNull();
    const soft = await sale(cashier, [soda]);
    expect(soft.status).toBe(201);
    const [none] = await query<{ n: string }>(`select count(*)::text n from sale_age_checks c join sales s on s.id = c.sale_id where s.public_id = $1::uuid`, [soft.body.data.id]);
    expect(none!.n).toBe("0");
  });

  it("the age check can be switched off", async () => {
    await put("/liquor/settings", t, { ageCheck: false });
    expect((await sale(cashier, [whisky])).status).toBe(201);
    await put("/liquor/settings", t, { ageCheck: true });
  });

  it("blocks alcohol outside the selling hours for a cashier, not for a manager, and only warns in warn mode", async () => {
    const now = nairobiNow().minutes;
    await put("/liquor/settings", t, { hoursMode: "block", openTime: hhmm(now + 120), closeTime: hhmm(now + 180) });
    const st = (await get("/liquor/settings", t)).body.data;
    expect(st.insideHours).toBe(false);
    const blocked = await sale(cashier, [whisky], { ageConfirmed: true });
    expect(blocked.status).toBe(403);
    expect(JSON.stringify(blocked.body)).toContain("selling hours");
    expect((await sale(manager, [whisky], { ageConfirmed: true })).status).toBe(201);
    expect((await sale(cashier, [soda])).status).toBe(201); // no alcohol, no rule
    // a sale made offline has already happened: never refused for the hours
    const off1 = await sale(cashier, [whisky], { ageConfirmed: true, offlineSoldAt: new Date(Date.now() - 60_000).toISOString() });
    expect(off1.status, JSON.stringify(off1.body)).toBe(201);
    await put("/liquor/settings", t, { hoursMode: "warn" });
    expect((await sale(cashier, [whisky], { ageConfirmed: true })).status).toBe(201);
    await put("/liquor/settings", t, { hoursMode: "off", openTime: "08:00", closeTime: "23:00" });
  });

  it("links a bottle to its tots and opens bottles into tots in one step", async () => {
    const l = await post("/liquor/tots", t, { bottleProductId: whisky, totProductId: tot, totsPerBottle: 30 });
    expect(l.status, JSON.stringify(l.body)).toBe(201);
    const id = l.body.data.id;
    expect(l.body.data).toMatchObject({ bottleName: "Whisky 750ml", totName: "Whisky tot 25ml", totsPerBottle: 30 });
    const before = await stockOf(whisky);
    const o = await post(`/liquor/tots/${id}/open`, t, { bottles: 2 });
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    expect(await stockOf(whisky)).toBe(before - 2);
    expect(await stockOf(tot)).toBe(60);
    expect(Number(o.body.data.totStock)).toBe(60);
    const [mv] = await query<{ n: string }>(`select count(*)::text n from inventory_movements where reference = 'OPEN BOTTLE'`);
    expect(mv!.n).toBe("2");
  });

  it("refuses to open more bottles than are in stock, and changes nothing", async () => {
    const id = (await get("/liquor/tots", t)).body.data[0].id;
    const bottles = await stockOf(whisky), tots = await stockOf(tot);
    const r = await post(`/liquor/tots/${id}/open`, t, { bottles: Math.ceil(bottles) + 5 });
    expect(r.status).toBe(400);
    expect(await stockOf(whisky)).toBe(bottles);
    expect(await stockOf(tot)).toBe(tots);
    expect((await post(`/liquor/tots/${id}/open`, t, { bottles: 0 })).status).toBe(400);
    expect((await post(`/liquor/tots/${id}/open`, t, { bottles: 1.5 })).status).toBe(400);
  });

  it("reports tots that were poured but never sold", async () => {
    const id = (await get("/liquor/tots", t)).body.data[0].id;
    const base = (await get("/liquor/tots/report", t)).body.data[0];
    expect(base).toMatchObject({ openedBottles: 2, openedTots: 60 });
    // sell 25 tots, then lose 5 off the counter
    await put("/liquor/settings", t, { ageCheck: false });
    for (let i = 0; i < 5; i++) expect((await post("/sales", t, { items: [{ productId: tot, quantity: 5, unitPrice: 150 }], paymentMethod: "cash", amountPaid: 750 })).status).toBe(201);
    await query(`update branch_stock set quantity = quantity - 5 where product_id = (select id from products where public_id = $1::uuid)`, [tot]);
    const rep = (await get("/liquor/tots/report", t)).body.data[0];
    expect(rep).toMatchObject({ openedTots: 60, sold: "25.000", onCounter: "30.000", unaccounted: "5.000", unaccountedValue: "750.00" });
    await put("/liquor/settings", t, { ageCheck: true });
    expect(id).toBeTruthy();
  });

  it("validates links, refuses duplicates, other businesses and stockless products", async () => {
    const other2 = (await createProduct(t, { name: "Vodka 750ml", costPrice: 1500, sellingPrice: 2000, stockQuantity: 5 })).id;
    const svc = (await createProduct(t, { name: "Service", costPrice: 0, sellingPrice: 10, tracksStock: false } as never)).id;
    expect((await post("/liquor/tots", t, { bottleProductId: whisky, totProductId: other2, totsPerBottle: 30 })).status).toBe(409);
    expect((await post("/liquor/tots", t, { bottleProductId: other2, totProductId: other2, totsPerBottle: 30 })).status).toBe(400);
    expect((await post("/liquor/tots", t, { bottleProductId: other2, totProductId: soda, totsPerBottle: 1 })).status).toBe(400);
    expect((await post("/liquor/tots", t, { bottleProductId: other2, totProductId: svc, totsPerBottle: 20 })).status).toBe(400);
    expect((await post("/liquor/tots", other, { bottleProductId: other2, totProductId: soda, totsPerBottle: 20 })).status).toBe(404);
    const id = (await get("/liquor/tots", t)).body.data[0].id;
    expect((await post(`/liquor/tots/${id}/open`, other, { bottles: 1 })).status).toBe(404);
    expect((await api("DELETE", `/liquor/tots/${id}`, { session: other })).status).toBe(404);
    expect((await api("DELETE", `/liquor/tots/${id}`, { session: t })).status).toBe(200);
    expect((await get("/liquor/tots", t)).body.data).toEqual([]);
  });
});
