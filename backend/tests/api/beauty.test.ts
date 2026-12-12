import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { del, get, post, put } from "../support/http.js";
import { addEmployee, createCustomer, createProduct, registerTenant, type Tenant } from "../support/seed.js";

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });
const at = (hhmm: string) => `${today()}T${hhmm}:00+03:00`;

describe("beauty pack: stylists, services, commission, appointments, client notes", () => {
  let t: Tenant, other: Tenant, off: Tenant, cashier: Tenant;
  let wanjiru: string, brian: string, braids: string, wash: string, shampoo: string, client: { id: string };

  const sell = (items: [string, number, number][], stylistId?: string, extra: object = {}) =>
    post("/sales", t, { ...(client && { customerId: client.id }), items: items.map(([productId, quantity, unitPrice]) => ({ productId, quantity, unitPrice })), paymentMethod: "cash", amountPaid: items.reduce((n, [, q, p]) => n + q * p, 0), ...(stylistId && { stylistId }), ...extra });

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Glow Salon");
    other = await registerTenant("Other Salon");
    off = await registerTenant("No Beauty Shop");
    await query(`update businesses set modules = array_append(modules, 'beauty') where id in ($1, $2)`, [t.businessId, other.businessId]);
    shampoo = (await createProduct(t, { name: "Argan Shampoo 400ml", costPrice: 600, sellingPrice: 1000, stockQuantity: 20 })).id;
    client = await createCustomer(t, "Faith Achieng", "0711222333");
    cashier = await addEmployee(t, "Cashier");
  }, 60_000);

  it("is closed to a client without the Beauty pack", async () => {
    const r = await get("/beauty/stylists", off);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toContain("Beauty pack");
  });

  it("manages stylists with commission rates", async () => {
    const a = await post("/beauty/stylists", t, { name: "Wanjiru", phone: "0700111222", serviceCommissionPercent: 40, productCommissionPercent: 10 });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    wanjiru = a.body.data.id;
    brian = (await post("/beauty/stylists", t, { name: "Brian", serviceCommissionPercent: 50 })).body.data.id;
    expect((await post("/beauty/stylists", t, { name: "wanjiru" })).status).toBe(409);
    expect((await post("/beauty/stylists", t, { name: "X", serviceCommissionPercent: 120 })).status).toBe(400);
    expect((await post("/beauty/stylists", t, { name: "" })).status).toBe(400);
    expect((await post("/beauty/stylists", cashier, { name: "Nope" })).status).toBe(403);
    expect((await post("/beauty/stylists", other, { name: "Wanjiru" })).status).toBe(201); // other business is separate
    const b = (await get("/beauty/stylists", t)).body.data;
    expect(b.map((s: { name: string }) => s.name)).toEqual(["Brian", "Wanjiru"]);
    expect(b[0]).toMatchObject({ serviceCommissionPercent: 50, productCommissionPercent: 10 });
    const u = await put(`/beauty/stylists/${brian}`, t, { name: "Brian K", serviceCommissionPercent: 45, productCommissionPercent: 5 });
    expect(u.body.data).toMatchObject({ name: "Brian K", serviceCommissionPercent: 45, productCommissionPercent: 5 });
    expect((await put(`/beauty/stylists/${brian}`, other, { name: "Hijack" })).status).toBe(404);
  });

  it("creates services that never count stock, and turns existing products into services", async () => {
    const a = await post("/beauty/services", t, { name: "Box braids", price: 3500, durationMinutes: 180, category: "Hair" });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.data).toMatchObject({ name: "Box braids", price: "3500.00", durationMinutes: 180, category: "Hair" });
    braids = a.body.data.id;
    wash = (await post("/beauty/services", t, { name: "Wash & blow-dry", price: 800, durationMinutes: 45, category: "Hair" })).body.data.id;
    expect((await post("/beauty/services", t, { name: "Box braids", price: 1 })).status).toBe(409);
    expect((await post("/beauty/services", t, { name: "Bad", price: 100, durationMinutes: 2 })).status).toBe(400);
    expect((await post("/beauty/services", t, { name: "Bad", price: -5 })).status).toBe(400);
    const u = await put(`/beauty/services/${wash}`, t, { name: "Wash & blow-dry", price: 900, durationMinutes: 50 });
    expect(u.body.data).toMatchObject({ price: "900.00", durationMinutes: 50 });
    const list = (await get("/beauty/services", t)).body.data;
    expect(list.map((s: { name: string }) => s.name)).toEqual(["Box braids", "Wash & blow-dry"]);
    const products = (await get("/products", t)).body.data;
    expect(products.find((p: { name: string }) => p.name === "Box braids")).toMatchObject({ isService: true });
    expect(products.find((p: { name: string }) => p.name === "Argan Shampoo 400ml").isService).toBeUndefined();
    const manicure = (await createProduct(t, { name: "Gel manicure", costPrice: 0, sellingPrice: 1500, stockQuantity: 0 })).id;
    expect((await post("/beauty/services/mark", t, { productIds: [manicure], durationMinutes: 60 })).body.data.marked).toBe(1);
    expect((await get("/beauty/services", t)).body.data.map((s: { name: string }) => s.name)).toContain("Gel manicure");
    expect((await post("/beauty/services", other, { name: "Box braids", price: 3500 })).status).toBe(201);
  });

  it("records the stylist and tip on a sale and works out commission", async () => {
    const s1 = await sell([[braids, 1, 3500], [shampoo, 1, 1000]], wanjiru, { tip: 200 });
    expect(s1.status, JSON.stringify(s1.body)).toBe(201);
    const s2 = await sell([[wash, 2, 900]], wanjiru);
    expect(s2.status).toBe(201);
    const s3 = await sell([[braids, 1, 3500]], brian, { tip: 100 });
    expect(s3.status).toBe(201);
    expect((await sell([[shampoo, 1, 1000]])).status).toBe(201); // no stylist: not in the report
    expect((await sell([[shampoo, 1, 1000]], "00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await sell([[shampoo, 1, 1000]], wanjiru, { tip: -1 })).status).toBe(400);
    expect((await sell([[shampoo, 1, 1000]], "nope")).status).toBe(400);
    const r = (await get("/beauty/commission", t)).body.data;
    expect(r.from).toBe(today());
    const w = r.stylists.find((x: { name: string }) => x.name === "Wanjiru");
    // services 3500 + 1800 = 5300 at 40% = 2120; products 1000 at 10% = 100; tips 200
    expect(w).toMatchObject({ clients: 2, services: "5300.00", products: "1000.00", commission: "2220.00", tips: "200.00", payable: "2420.00" });
    const b = r.stylists.find((x: { name: string }) => x.name === "Brian K");
    // services 3500 at 45% = 1575; tip 100
    expect(b).toMatchObject({ clients: 1, services: "3500.00", products: "0.00", commission: "1575.00", payable: "1675.00" });
    expect((await get("/beauty/commission?from=2020-01-01&to=2020-01-02", t)).body.data.stylists.every((x: { clients: number }) => x.clients === 0)).toBe(true);
    expect((await get("/beauty/commission", cashier)).status).toBe(403);
  });

  it("a voided sale drops out of commission", async () => {
    const s = await sell([[braids, 1, 3500]], brian);
    const before = (await get("/beauty/commission", t)).body.data.stylists.find((x: { name: string }) => x.name === "Brian K");
    await query(`update sales set status = 'voided' where public_id = $1::uuid`, [s.body.data.id]);
    const after = (await get("/beauty/commission", t)).body.data.stylists.find((x: { name: string }) => x.name === "Brian K");
    expect(Number(before.services) - Number(after.services)).toBe(3500);
  });

  it("books appointments, refuses clashes for a stylist, and tracks status", async () => {
    const a = await post("/beauty/appointments", t, { clientName: "Faith Achieng", clientPhone: "0711222333", customerId: client.id, stylistId: wanjiru, serviceId: braids, startsAt: at("10:00") });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.data).toMatchObject({ durationMinutes: 180, status: "booked", stylistName: "Wanjiru", serviceName: "Box braids" });
    const clash = await post("/beauty/appointments", t, { clientName: "Grace", stylistId: wanjiru, serviceId: wash, startsAt: at("12:30") });
    expect(clash.status).toBe(409);
    expect(JSON.stringify(clash.body)).toContain("already has Faith Achieng");
    expect((await post("/beauty/appointments", t, { clientName: "Grace", stylistId: wanjiru, serviceId: wash, startsAt: at("13:00") })).status).toBe(201); // starts exactly when the first ends
    expect((await post("/beauty/appointments", t, { clientName: "Mary", stylistId: brian, serviceId: wash, startsAt: at("10:30") })).status).toBe(201); // another stylist is free
    expect((await post("/beauty/appointments", t, { clientName: "", startsAt: at("09:00") })).status).toBe(400);
    expect((await post("/beauty/appointments", t, { clientName: "X", startsAt: "not a time" })).status).toBe(400);
    expect((await post("/beauty/appointments", t, { clientName: "X", stylistId: wanjiru, startsAt: at("09:00"), durationMinutes: 2 })).status).toBe(400);
    const day = (await get(`/beauty/appointments?day=${today()}`, t)).body.data;
    expect(day.map((x: { clientName: string }) => x.clientName)).toEqual(["Faith Achieng", "Mary", "Grace"]);
    const id = day[0].id;
    expect((await put(`/beauty/appointments/${id}`, t, { status: "arrived" })).body.data.status).toBe("arrived");
    // a cancelled booking frees the slot
    expect((await put(`/beauty/appointments/${id}`, t, { status: "cancelled" })).body.data.status).toBe("cancelled");
    expect((await post("/beauty/appointments", t, { clientName: "Late", stylistId: wanjiru, serviceId: wash, startsAt: at("11:00") })).status).toBe(201);
    expect((await put(`/beauty/appointments/${id}`, t, { status: "booked" })).status).toBe(400);
    expect((await put(`/beauty/appointments/${id}`, t, { status: "weird" })).status).toBe(400);
    expect((await put(`/beauty/appointments/${id}`, other, { status: "done" })).status).toBe(404);
    expect((await get(`/beauty/appointments?day=${today()}`, other)).body.data).toEqual([]);
  });

  it("moves an appointment without clashing with itself", async () => {
    const day = (await get(`/beauty/appointments?day=${today()}`, t)).body.data;
    const mary = day.find((x: { clientName: string }) => x.clientName === "Mary");
    expect((await put(`/beauty/appointments/${mary.id}`, t, { startsAt: at("10:45") })).status).toBe(200); // overlaps only itself
    const grace = day.find((x: { clientName: string }) => x.clientName === "Grace");
    expect((await put(`/beauty/appointments/${grace.id}`, t, { stylistId: brian, startsAt: at("11:00") })).status).toBe(409); // Mary is with Brian then
  });

  it("keeps client notes and lists clients who have not been back", async () => {
    const p = await put(`/beauty/clients/${client.id}`, t, { allergyNote: "Patch test before relaxer", preferences: "Knotless, medium", birthday: "1995-12-20" });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.data).toMatchObject({ name: "Faith Achieng", allergyNote: "Patch test before relaxer", birthday: "1995-12-20" });
    expect(p.body.data.visits).toBeGreaterThan(0);
    expect(Number(p.body.data.spent)).toBeGreaterThan(0);
    expect((await put(`/beauty/clients/${client.id}`, t, { birthday: "tomorrow" })).status).toBe(400);
    expect((await get(`/beauty/clients/${client.id}`, other)).status).toBe(404);
    const old = await createCustomer(t, "Old Client", "0733444555");
    const sale = await post("/sales", t, { customerId: old.id, items: [{ productId: shampoo, quantity: 1, unitPrice: 1000 }], paymentMethod: "cash", amountPaid: 1000 });
    await query(`update sales set sale_date = now() - interval '90 days' where public_id = $1::uuid`, [sale.body.data.id]);
    const o = (await get("/beauty/clients?days=60", t)).body.data;
    expect(o.lapsed.map((c: { name: string }) => c.name)).toEqual(["Old Client"]);
    expect(o.lapsed[0].visits).toBe(1);
    expect(o.birthdays.every((b: { inDays: number }) => b.inDays >= 0 && b.inDays <= 30)).toBe(true);
  });

  it("archives a stylist and removes a service", async () => {
    expect((await del(`/beauty/stylists/${brian}`, t)).status).toBe(200);
    expect((await get("/beauty/stylists", t)).body.data.map((s: { name: string }) => s.name)).toEqual(["Wanjiru"]);
    expect((await sell([[shampoo, 1, 1000]], brian)).status).toBe(404);
    expect((await get("/beauty/commission", t)).body.data.stylists.map((x: { name: string }) => x.name)).toContain("Brian K"); // history kept
    expect((await del(`/beauty/services/${wash}`, t)).status).toBe(200);
    expect((await get("/beauty/services", t)).body.data.map((s: { name: string }) => s.name)).not.toContain("Wash & blow-dry");
    expect((await del(`/beauty/services/${shampoo}`, t)).status).toBe(404); // a normal product is not a service
  });
});
