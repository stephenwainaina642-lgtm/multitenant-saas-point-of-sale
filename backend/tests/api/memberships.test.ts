import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { get, post, put, del } from "../support/http.js";
import { addEmployee, createCustomer, registerTenant, type Tenant } from "../support/seed.js";

describe("memberships & passes", () => {
  let t: Tenant, off: Tenant, cashier: Tenant;
  let monthly: { id: string; productId: string }, pack: { id: string; productId: string };
  let ann: string, ben: string;
  const sell = (who: Tenant, productId: string, customerId?: string, qty = 1, price = 3000) =>
    post("/sales", who, { items: [{ productId, quantity: qty, unitPrice: price }], paymentMethod: "cash", amountPaid: price * qty, ...(customerId && { customerId }) });
  const day = (n: number) => new Date(Date.now() + n * 86_400_000 + 3 * 3_600_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Fit Gym");
    off = await registerTenant("No Gym Shop");
    await query(`update businesses set modules = array_append(modules, 'memberships') where id = $1`, [t.businessId]);
    cashier = await addEmployee(t, "Cashier");
    ann = (await createCustomer(t, "Ann Gym", "0712345678")).id;
    ben = (await createCustomer(t, "Ben Pack", "0722000111")).id;
    monthly = (await post("/memberships/plans", t, { name: "Monthly gym", price: 3000, durationDays: 30 })).body.data;
    pack = (await post("/memberships/plans", t, { name: "5 massage pack", price: 10000, visits: 5 })).body.data;
  }, 60_000);

  it("is closed to a client without the Memberships & passes module", async () => {
    const r = await get("/memberships/plans", off);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toContain("Memberships & passes");
  });

  it("creates plans as sellable products and validates the limits", async () => {
    expect(monthly).toMatchObject({ name: "Monthly gym", price: "3000.00", durationDays: 30, visits: null });
    expect((await post("/memberships/plans", t, { name: "No limit", price: 1 })).status).toBe(400);
    expect((await post("/memberships/plans", t, { name: "monthly gym", price: 1, durationDays: 7 })).status).toBe(409);
    expect((await post("/memberships/plans", t, { name: "Bad", price: 1, visits: 0 })).status).toBe(400);
    expect((await post("/memberships/plans", cashier, { name: "Hack", price: 1, durationDays: 7 })).status).toBe(403);
  });

  it("will not sell a plan without a customer, and the sale does not happen", async () => {
    const before = (await query<{ n: string }>(`select count(*)::text as n from sales where business_id = $1`, [t.businessId]))[0]!.n;
    const r = await sell(t, monthly.productId);
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain("Choose the customer");
    expect((await query<{ n: string }>(`select count(*)::text as n from sales where business_id = $1`, [t.businessId]))[0]!.n).toBe(before);
  });

  it("selling a monthly plan starts a 30 day membership, and renewing continues from its end", async () => {
    expect((await sell(t, monthly.productId, ann)).status).toBe(201);
    let m = (await get("/memberships/members?q=ann", t)).body.data;
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ name: "Ann Gym", plan: "Monthly gym", state: "active", visitsLeft: null, startsOn: day(0), expiresOn: day(29) });
    expect((await sell(t, monthly.productId, ann)).status).toBe(201);
    m = (await get("/memberships/members?q=ann", t)).body.data;
    expect(m).toHaveLength(2);
    expect(m.map((x: { expiresOn: string }) => x.expiresOn).sort()).toEqual([day(29), day(59)]);
  });

  it("checks a member in, blocks a double tap, and counts the visit", async () => {
    const r = await post("/memberships/checkin", t, { customerId: ann });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ name: "Ann Gym", plan: "Monthly gym", visitsLeft: null });
    const again = await post("/memberships/checkin", t, { customerId: ann });
    expect(again.status).toBe(409);
    expect(JSON.stringify(again.body)).toContain("already checked in");
    expect((await get("/memberships/checkins/today", t)).body.data).toHaveLength(1);
    expect((await get("/memberships/summary", t)).body.data).toMatchObject({ checkInsToday: 1 });
  });

  it("a visit pack gives its visits and refuses when they run out", async () => {
    expect((await sell(t, pack.productId, ben, 1, 10000)).status).toBe(201);
    const m = (await get("/memberships/members?q=ben", t)).body.data[0];
    expect(m).toMatchObject({ visitsLeft: 5, expiresOn: null, state: "active" });
    for (let i = 0; i < 5; i++) {
      await query(`update membership_checkins set created_at = created_at - interval '1 hour' where customer_id = (select id from customers where public_id = $1::uuid)`, [ben]);
      const r = await post("/memberships/checkin", t, { customerId: ben });
      expect(r.status).toBe(200);
      expect(r.body.data.visitsLeft).toBe(4 - i);
    }
    await query(`update membership_checkins set created_at = created_at - interval '1 hour' where customer_id = (select id from customers where public_id = $1::uuid)`, [ben]);
    const out = await post("/memberships/checkin", t, { customerId: ben });
    expect(out.status).toBe(409);
    expect(JSON.stringify(out.body)).toContain("no visits left");
    expect((await get("/memberships/members?q=ben", t)).body.data[0].state).toBe("used_up");
  });

  it("an expired membership is refused with the reason", async () => {
    const carl = (await createCustomer(t, "Carl Late", "0733000222")).id;
    await sell(t, monthly.productId, carl);
    await query(`update memberships set starts_on = starts_on - 60, expires_on = expires_on - 60 where customer_id = (select id from customers where public_id = $1::uuid)`, [carl]);
    const r = await post("/memberships/checkin", t, { customerId: carl });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain("has expired");
    expect((await get("/memberships/members?state=expired", t)).body.data.map((x: { name: string }) => x.name)).toContain("Carl Late");
    expect((await post("/memberships/checkin", t, { customerId: (await createCustomer(t, "Dan None")).id })).status).toBe(404);
  });

  it("a membership ending in a few days shows as expiring", async () => {
    const eve = (await createCustomer(t, "Eve Soon", "0744000333")).id;
    await sell(t, monthly.productId, eve);
    await query(`update memberships set expires_on = (now() at time zone 'Africa/Nairobi')::date + 3 where customer_id = (select id from customers where public_id = $1::uuid)`, [eve]);
    const m = (await get("/memberships/members?q=eve", t)).body.data[0];
    expect(m).toMatchObject({ state: "expiring", daysLeft: 3 });
    expect((await get("/memberships/summary", t)).body.data.expiring).toBeGreaterThanOrEqual(1);
  });

  it("freezing blocks check-in and unfreezing pushes the end date out", async () => {
    const fay = (await createCustomer(t, "Fay Away", "0755000444")).id;
    await sell(t, monthly.productId, fay);
    const id = (await get("/memberships/members?q=fay", t)).body.data[0].id;
    expect((await post(`/memberships/members/${id}/freeze`, t, {})).body.data.state).toBe("frozen");
    expect((await post("/memberships/checkin", t, { customerId: fay })).status).toBe(409);
    await query(`update memberships set frozen_on = frozen_on - 10 where public_id = $1::uuid`, [id]);
    const u = (await post(`/memberships/members/${id}/unfreeze`, t, {})).body.data;
    expect(u.state).toBe("active");
    expect(u.expiresOn).toBe(day(39));
    expect((await post(`/memberships/members/${id}/unfreeze`, t, {})).status).toBe(409);
  });

  it("adjusts days and visits, and a cashier cannot manage memberships", async () => {
    const id = (await get("/memberships/members?q=ann", t)).body.data[0].id;
    const r = await post(`/memberships/members/${id}/adjust`, t, { addDays: 5 });
    expect(r.status).toBe(200);
    expect((await post(`/memberships/members/${id}/adjust`, t, { addVisits: 2 })).status).toBe(409);
    expect((await post(`/memberships/members/${id}/adjust`, t, {})).status).toBe(400);
    expect((await post(`/memberships/members/${id}/cancel`, cashier, {})).status).toBe(403);
    expect((await post("/memberships/checkin", cashier, { customerId: ann })).status).toBeLessThan(500);
  });

  it("voiding the sale cancels the membership it created", async () => {
    const gus = (await createCustomer(t, "Gus Refund", "0766000555")).id;
    const s = await sell(t, monthly.productId, gus);
    expect((await post(`/sales/${s.body.data.id}/void`, t, { reason: "Wrong plan", refundMethod: "cash" })).status).toBe(200);
    expect((await get("/memberships/members?q=gus", t)).body.data[0].state).toBe("cancelled");
    expect((await post("/memberships/checkin", t, { customerId: gus })).status).toBe(409);
  });

  it("removing a plan keeps its members", async () => {
    expect((await put(`/memberships/plans/${pack.id}`, t, { name: "5 massage pack", price: 9000, visits: 5 })).body.data.price).toBe("9000.00");
    expect((await del(`/memberships/plans/${pack.id}`, t)).status).toBe(200);
    expect((await get("/memberships/plans", t)).body.data).toHaveLength(1);
    expect((await get("/memberships/members?q=ben", t)).body.data).toHaveLength(1);
  });
});
