import { describe, it, expect, beforeAll } from "vitest";
import { resetData } from "../support/db.js";
import { get, post } from "../support/http.js";
import { addEmployee, createProduct, registerTenant, type Tenant } from "../support/seed.js";

describe("busy hours report", () => {
  let t: Tenant, cashier: Tenant, p: { id: string };
  const today = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Busy Eatery");
    cashier = await addEmployee(t, "Cashier");
    p = await createProduct(t, { name: "Chips", sku: "CH-1", costPrice: 100, sellingPrice: 200, stockQuantity: 100 });
  }, 60_000);

  it("adds up today's sales into the right hour of the business's local day", async () => {
    for (const q of [1, 2]) expect((await post("/sales", t, { items: [{ productId: p.id, quantity: q, unitPrice: 200 }], paymentMethod: "cash", amountPaid: 200 * q })).status).toBe(201);
    const r = await get(`/reports/busy-hours?startDate=${today()}&endDate=${today()}`, t);
    expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d.hours).toHaveLength(24);
    expect(d.totalSales).toBe(2);
    expect(d.hours.reduce((n: number, h: { total: number }) => n + h.total, 0)).toBe(600);
    const nowHour = new Date(Date.now() + 3 * 3_600_000).getUTCHours();
    expect(d.busiest).toBe(nowHour);
    expect(d.hours[nowHour].sales).toBe(2);
  });

  it("leaves out voided sales and needs the reports permission", async () => {
    const s = await post("/sales", t, { items: [{ productId: p.id, quantity: 5, unitPrice: 200 }], paymentMethod: "cash", amountPaid: 1000 });
    await post(`/sales/${s.body.data.id}/void`, t, { reason: "Mistake", refundMethod: "cash" });
    const d = (await get(`/reports/busy-hours?startDate=${today()}&endDate=${today()}`, t)).body.data;
    expect(d.totalSales).toBe(2);
    expect((await get(`/reports/busy-hours?startDate=${today()}&endDate=${today()}`, cashier)).status).toBe(403);
    expect((await get("/reports/busy-hours", t)).status).toBe(400);
  });
});
