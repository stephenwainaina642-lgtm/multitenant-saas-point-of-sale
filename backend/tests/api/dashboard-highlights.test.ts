import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { get, post } from "../support/http.js";
import { addEmployee, createCustomer, createProduct, registerTenant, type Tenant } from "../support/seed.js";

type Tile = { id: string; module: string; label: string; value: number | string; format: string; tone: string; page: string; note?: string };
const tiles = async (t: Tenant) => ((await get("/dashboard", t)).body.data.highlights ?? []) as Tile[];

describe("dashboard highlights follow the client's modules", () => {
  let plain: Tenant, full: Tenant, cashier: Tenant;

  beforeAll(async () => {
    await resetData();
    plain = await registerTenant("Plain Shop");
    full = await registerTenant("Everything Shop");
    await query(`update businesses set modules = '{}' where id = $1`, [plain.businessId]);
    await query(`update businesses set modules = $2::text[] where id = $1`, [full.businessId, ["supermarket", "credit", "layby", "tables", "liquor", "hardware", "beauty", "memberships", "shifts", "expenses", "mpesa", "pharmacy", "rooms"]]);
    cashier = await addEmployee(full, "Cashier");
  }, 60_000);

  it("a business with no optional modules gets no module cards", async () => {
    expect(await tiles(plain)).toEqual([]);
  });

  it("each module the client has adds its own cards, pointing at its own screen", async () => {
    const t = await tiles(full);
    const byModule = (m: string) => t.filter((x) => x.module === m);
    expect(byModule("supermarket").map((x) => x.page).sort()).toEqual(["Expiry", "Expiry", "Offers"]);
    expect(byModule("credit")[0]).toMatchObject({ label: "Overdue customer debt", page: "Credit control", format: "money", value: 0, tone: "ok" });
    expect(byModule("liquor")[0]).toMatchObject({ value: "Not set", tone: "info", page: "Wines & spirits" });
    expect(byModule("hardware").map((x) => x.label)).toEqual(["Deliveries to make", "Owed on building sites"]);
    expect(byModule("beauty")[0]).toMatchObject({ label: "Appointments today", value: 0, page: "Beauty" });
    expect(byModule("memberships").map((x) => x.id)).toEqual(["mb-active", "mb-expiring", "mb-checkins"]);
    for (const m of ["layby", "tables", "shifts", "expenses", "mpesa", "pharmacy", "rooms"]) expect(byModule(m).length, m).toBeGreaterThan(0);
    // Every card names a real menu page and has a value.
    for (const x of t) { expect(x.page.length).toBeGreaterThan(0); expect(x.value).not.toBeNull(); }
  });

  it("the numbers move with the data", async () => {
    const c = await createCustomer(full, "Late Payer");
    const p = await createProduct(full, { name: "Goods", costPrice: 50, sellingPrice: 100, stockQuantity: 10 });
    const sale = await post("/sales", full, { customerId: c.id, items: [{ productId: p.id, quantity: 2, unitPrice: 100 }], paymentMethod: "cash", amountPaid: 0 });
    expect(sale.status).toBe(201);
    await query(`update sales set sale_date = now() - interval '40 days' where business_id = $1`, [full.businessId]);
    await post("/liquor/empties", full, { name: "Crate", depositAmount: 300 });
    await query(`update liquor_settings set licence_expiry = (now() at time zone 'Africa/Nairobi')::date + 10 where business_id = $1`, [full.businessId]).catch(() => undefined);
    await post("/liquor/settings", full, {}).catch(() => undefined);
    const t = await tiles(full);
    const credit = t.find((x) => x.id === "cr-overdue")!;
    expect(credit.value).toBe(200);
    expect(credit.tone).toBe("bad");
    expect(credit.note).toContain("1 customer");
    expect(t.find((x) => x.id === "lq-empties")).toMatchObject({ value: 0, page: "Wines & spirits" });
  });

  it("a cashier only sees the cards their role may open", async () => {
    const mine = await tiles(cashier);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.find((x) => x.module === "expenses")).toBeUndefined();
    for (const m of ["mpesa", "pharmacy", "rooms"]) expect(mine.find((x) => x.module === m), m).toBeUndefined();
    expect(mine.find((x) => x.module === "tables")).toBeDefined();
  });
});
