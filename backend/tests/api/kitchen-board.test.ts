import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { get, post } from "../support/http.js";
import { registerTenant, type Tenant } from "../support/seed.js";

describe("kitchen board", () => {
  let t: Tenant, other: Tenant, pilau: string, tea: string;
  const open = async (name: string) => {
    const tb = (await post("/hotel/tables", t, { name, seats: 4 })).body.data.id as string;
    return (await post(`/hotel/tables/${tb}/orders`, t, { guestName: "Guest" })).body.data.id as string;
  };

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Kitchen Cafe", "hotel");
    other = await registerTenant("Other Cafe", "hotel");
    pilau = (await post("/products", t, { name: "Pilau", costPrice: 0, sellingPrice: 450, tracksStock: false })).body.data.id;
    tea = (await post("/products", t, { name: "Tea", costPrice: 0, sellingPrice: 60, tracksStock: false })).body.data.id;
  }, 60_000);

  it("shows only what has been sent to the kitchen, oldest first, and moves it when marked ready", async () => {
    const o1 = await open("K1"); const o2 = await open("K2");
    await post(`/hotel/orders/${o1}/items`, t, { productId: pilau, quantity: 2, note: "no onions" });
    await post(`/hotel/orders/${o1}/items`, t, { productId: tea, quantity: 1 });
    expect((await get("/hotel/kitchen", t)).body.data.waiting).toHaveLength(0);
    await post(`/hotel/orders/${o1}/send`, t, {});
    await post(`/hotel/orders/${o2}/items`, t, { productId: tea, quantity: 3 });
    await post(`/hotel/orders/${o2}/send`, t, {});
    let b = (await get("/hotel/kitchen", t)).body.data;
    expect(b.waiting.map((o: { table: string }) => o.table)).toEqual(["K1", "K2"]);
    expect(b.waiting[0].items).toHaveLength(2);
    expect(b.waiting[0].items[0]).toMatchObject({ name: "Pilau", quantity: "2", note: "no onions" });
    expect(b.ready).toHaveLength(0);

    const r = await post(`/hotel/kitchen/orders/${o1}/ready`, t, {});
    expect(r.status).toBe(200);
    expect(r.body.data.ready).toBe(2);
    b = (await get("/hotel/kitchen", t)).body.data;
    expect(b.waiting.map((o: { table: string }) => o.table)).toEqual(["K2"]);
    expect(b.ready.map((o: { table: string }) => o.table)).toEqual(["K1"]);
    expect((await post(`/hotel/kitchen/orders/${o1}/ready`, t, {})).status).toBe(409);
    expect((await get(`/hotel/orders/${o1}`, t)).body.data.items.every((i: { readyAt: string | null }) => i.readyAt)).toBe(true);
  });

  it("marks one dish ready, takes a mistake back, and ignores unsent or removed items", async () => {
    const o = await open("K3");
    const a = (await post(`/hotel/orders/${o}/items`, t, { productId: pilau, quantity: 1 })).body.data;
    await post(`/hotel/orders/${o}/items`, t, { productId: tea, quantity: 1 });
    await post(`/hotel/orders/${o}/send`, t, {});
    await post(`/hotel/orders/${o}/items`, t, { productId: tea, quantity: 5 });   // added after sending: not on the board yet
    const full = (await get(`/hotel/orders/${o}`, t)).body.data;
    const pil = full.items.find((i: { name: string }) => i.name === "Pilau").id;
    expect((await post(`/hotel/kitchen/orders/${o}/items/${pil}/ready`, t, {})).body.data.ready).toBe(1);
    let w = (await get("/hotel/kitchen", t)).body.data.waiting.find((x: { table: string }) => x.table === "K3");
    expect(w.items.filter((i: { readyAt: string | null }) => !i.readyAt)).toHaveLength(1);
    expect(w.items).toHaveLength(2);
    expect((await post(`/hotel/kitchen/orders/${o}/undo`, t, {})).body.data.undone).toBe(1);
    w = (await get("/hotel/kitchen", t)).body.data.waiting.find((x: { table: string }) => x.table === "K3");
    expect(w.items.every((i: { readyAt: string | null }) => !i.readyAt)).toBe(true);
    void a;
  });

  it("drops a paid order from the board after 20 minutes, and never shows a cancelled one", async () => {
    const paid = await open("K5"); const gone = await open("K6");
    for (const o of [paid, gone]) { await post(`/hotel/orders/${o}/items`, t, { productId: tea, quantity: 1 }); await post(`/hotel/orders/${o}/send`, t, {}); }
    expect((await post(`/hotel/orders/${paid}/bill`, t, {})).status).toBe(200);
    expect((await post(`/hotel/orders/${gone}/cancel`, t, { reason: "Guest left" })).status).toBe(200);
    const names = async () => (await get("/hotel/kitchen", t)).body.data.waiting.map((o: { table: string }) => o.table);
    expect(await names()).toContain("K5");
    expect(await names()).not.toContain("K6");
    await query(`update table_order_items set sent_at = now() - interval '25 minutes' where order_id = (select id from table_orders where public_id = $1::uuid)`, [paid]);
    expect(await names()).not.toContain("K5");
  });

  it("keeps one business out of another's kitchen and needs a sign-in", async () => {
    expect((await get("/hotel/kitchen", other)).body.data.waiting).toHaveLength(0);
    const o = await open("K4");
    await post(`/hotel/orders/${o}/items`, t, { productId: tea, quantity: 1 });
    await post(`/hotel/orders/${o}/send`, t, {});
    expect((await post(`/hotel/kitchen/orders/${o}/ready`, other, {})).status).toBe(409);
    expect((await get("/hotel/kitchen", undefined)).status).toBe(401);
  });
});
