import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { addEmployee, registerTenant, type Tenant } from "../support/seed.js";

const BASE = `http://localhost:${loadTestConfig().apiPort}/api`;
const call = async (method: string, path: string, t: Tenant, body?: unknown) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { "Content-Type": "application/json", "X-Auth-Mode": "bearer", Authorization: `Bearer ${t.token}`, "X-Business-ID": t.businessPublicId }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as any };
};
const validEan = (c: string) => /^\d{13}$/.test(c) && (10 - (c.slice(0, 12).split("").reduce((n, d, i) => n + Number(d) * (i % 2 ? 3 : 1), 0) % 10)) % 10 === Number(c[12]);

describe("assign shop barcodes", () => {
  let a: Tenant, b: Tenant, clerk: Tenant;
  const ids: string[] = [];
  let hasCode = "";
  beforeAll(async () => {
    await resetData();
    a = await registerTenant("Label Shop");
    b = await registerTenant("Other Label Shop");
    clerk = await addEmployee(a, "cashier");
    for (let i = 0; i < 5; i++) ids.push((await call("POST", "/products", a, { name: `Item ${i}`, sellingPrice: 100, costPrice: 50, stockQuantity: 1 })).body.data.id);
    hasCode = (await call("POST", "/products", a, { name: "Branded", sellingPrice: 100, costPrice: 50, stockQuantity: 1, barcode: "6001234567899" })).body.data.id;
  }, 60_000);

  it("needs the products permission and a sensible list", async () => {
    expect((await call("POST", "/products/assign-barcodes", clerk, { ids })).status).toBe(403);
    expect((await call("POST", "/products/assign-barcodes", a, { ids: [] })).status).toBe(400);
    expect((await call("POST", "/products/assign-barcodes", a, { ids: ["nope"] })).status).toBe(400);
    expect((await call("POST", "/products/assign-barcodes", a, {})).status).toBe(400);
  });

  it("gives each product a different valid in-store EAN-13, and never overwrites an existing barcode", async () => {
    const r = await call("POST", "/products/assign-barcodes", a, { ids: [...ids, hasCode] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.assigned).toHaveLength(5);
    expect(r.body.data.skipped).toBe(1);
    const codes = r.body.data.assigned.map((x: any) => x.barcode);
    expect(new Set(codes).size).toBe(5);
    for (const c of codes) { expect(validEan(c), c).toBe(true); expect(c.startsWith("20")).toBe(true); }
    const list = (await call("GET", "/products", a)).body.data;
    expect(list.find((p: any) => p.id === hasCode).barcode).toBe("6001234567899");
    expect(list.find((p: any) => p.id === ids[0]).barcode).toBe(codes.find((_: string, i: number) => r.body.data.assigned[i].id === ids[0]));
    // asking again changes nothing
    const again = await call("POST", "/products/assign-barcodes", a, { ids });
    expect(again.body.data.assigned).toHaveLength(0);
  });

  it("cannot touch another business's products", async () => {
    const mine = (await call("POST", "/products", b, { name: "Theirs", sellingPrice: 10, costPrice: 5, stockQuantity: 1 })).body.data.id;
    const r = await call("POST", "/products/assign-barcodes", a, { ids: [mine] });
    expect(r.body.data.assigned).toHaveLength(0);
    const [row] = await query<any>(`select barcode from products where public_id = $1::uuid`, [mine]);
    expect(row.barcode).toBeNull();
  });
});
