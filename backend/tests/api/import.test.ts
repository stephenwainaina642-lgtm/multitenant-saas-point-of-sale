import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { del, get, post } from "../support/http.js";
import { addEmployee, createProduct, ledgerViolations, registerTenant } from "../support/seed.js";

const count = async (table: string, businessId: string) =>
  Number((await query(`select count(*)::int as n from ${table} where business_id = $1`, [businessId]))[0]!.n);

describe("CSV import (products and customers)", () => {
  beforeAll(resetData);

  it("can skip products that already exist instead of failing the whole file", async () => {
    const t = await registerTenant("Skip Shop");
    await createProduct(t, { name: "Tusker Lager 500ml", sku: "TUS-5", costPrice: 155, sellingPrice: 220 });
    const rows = [
      { name: "tusker lager 500ml", sku: "NEW-1", sellingPrice: "220" }, // same name, other capitals
      { name: "Fresh name", sku: "TUS-5", sellingPrice: "50" }, // same SKU
      { name: "Brand new", sku: "NEW-3", barcode: "B-3", sellingPrice: "100", stockQuantity: "5" },
      { name: "Another new", sellingPrice: "70" },
    ];
    const strict = await post("/import/products", t, { rows, dryRun: true });
    expect(strict.status).toBe(422);
    const dry = await post("/import/products", t, { rows, dryRun: true, skipExisting: true });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect(dry.body.data).toMatchObject({ total: 4, valid: 2, skipped: 2, errors: [] });
    const res = await post("/import/products", t, { rows, skipExisting: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({ created: 2, skipped: 2 });
    expect(await count("products", t.businessId)).toBe(3);
    const again = await post("/import/products", t, { rows, skipExisting: true });
    expect(again.body.data).toMatchObject({ created: 0, valid: 0, skipped: 4 });
    expect(await count("products", t.businessId)).toBe(3);
    // duplicates inside the file are still an error
    const twice = await post("/import/products", t, { rows: [{ name: "Dup", sellingPrice: "1" }, { name: "Dup", sellingPrice: "1" }], skipExisting: true });
    expect(twice.status).toBe(422);
  });

  it("imports made-to-order dishes that keep no stock, and rejects a bad value or a stock count on one", async () => {
    const t = await registerTenant("Kitchen Import");
    const rows = [
      { name: "Chapati & Beans", sellingPrice: "120", madeToOrder: "yes" },
      { name: "Ugali Fish", sellingPrice: "650", costPrice: "300", madeToOrder: "TRUE", stockQuantity: "" },
      { name: "Soda Crate Item", sellingPrice: "80", stockQuantity: "24", madeToOrder: "no" },
    ];
    const res = await post("/import/products", t, { rows });
    expect(res.status).toBe(201);
    const flags = await query<{ name: string; tracks_stock: boolean }>(`select name, tracks_stock from products where business_id = $1 and name in ('Chapati & Beans', 'Ugali Fish', 'Soda Crate Item') order by name`, [t.businessId]);
    expect(flags).toEqual([{ name: "Chapati & Beans", tracks_stock: false }, { name: "Soda Crate Item", tracks_stock: true }, { name: "Ugali Fish", tracks_stock: false }]);
    const bad = await post("/import/products", t, { rows: [{ name: "Odd One", sellingPrice: "10", madeToOrder: "maybe" }, { name: "Odd Two", sellingPrice: "10", stockQuantity: "5", madeToOrder: "yes" }], dryRun: true });
    expect(bad.body.data.errors.map((e: { field: string }) => e.field).sort()).toEqual(["Made to order", "Opening stock"]);
  });

  it("explains a barcode that a spreadsheet app turned into scientific notation", async () => {
    const t = await registerTenant("Sci Shop");
    const rows = [
      { name: "A", barcode: "2E+12", sellingPrice: "10" },
      { name: "B", barcode: "2E+12", sellingPrice: "10" },
      { name: "C", sku: "1.5E+11", sellingPrice: "10" },
      { name: "D", barcode: "ABC-2E12", sellingPrice: "10" },
    ];
    const res = await post("/import/products", t, { rows, dryRun: true });
    const errs = res.body.data.errors as { row: number; message: string }[];
    expect(errs.map((e) => e.row)).toEqual([1, 2, 3]);
    expect(errs.every((e) => e.message.includes("looks like a long number that a spreadsheet app shortened"))).toBe(true);
    expect(res.body.data.valid).toBe(1);
  });

  it("imports products with exact money and quantities, opening-stock movements and an audit entry", async () => {
    const t = await registerTenant("Import Shop");
    const rows = [
      { name: "Cement 50kg", sku: "CEM-50", costPrice: "690", sellingPrice: "1,250.50", stockQuantity: "200", minimumStock: "40", unitOfMeasure: "bag" },
      { name: "GI Pipe", sku: "PIPE", barcode: "600111", costPrice: "310.25", sellingPrice: "420", stockQuantity: "150.505", unitOfMeasure: "metre" },
      { name: "Service call", sellingPrice: "500", stockQuantity: "" },
    ];
    const dry = await post("/import/products", t, { rows, dryRun: true });
    expect(dry.status).toBe(200);
    expect(dry.body.data).toMatchObject({ dryRun: true, total: 3, valid: 3, created: 0, errors: [] });
    expect(await count("products", t.businessId)).toBe(0);

    const res = await post("/import/products", t, { rows });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.created).toBe(3);

    const products = (await get("/products", t)).body.data;
    const cement = products.find((p: any) => p.sku === "CEM-50");
    expect(Number(cement.sellingPrice)).toBe(1250.5);
    expect(Number(cement.stockQuantity)).toBe(200);
    expect(Number(products.find((p: any) => p.sku === "PIPE").stockQuantity)).toBe(150.505);
    expect(products.find((p: any) => p.name === "Service call").unitOfMeasure).toBe("piece");
    // opening stock is explained by movements, only for products that had stock
    expect(await count("inventory_movements", t.businessId)).toBe(2);
    expect((await query(`select count(*)::int as n from audit_logs where business_id = $1 and action = 'product.import'`, [t.businessId]))[0]!.n).toBe(1);
    expect(await ledgerViolations()).toEqual([]);
  });

  it("creates nothing when any row is wrong, and says which row and field", async () => {
    const t = await registerTenant("Bad Rows Shop");
    await createProduct(t, { name: "Existing Item", sku: "EX-1", barcode: "999", costPrice: 1, sellingPrice: 2, stockQuantity: 1 });
    const gone = await createProduct(t, { name: "Old Item", sku: "OLD-1", costPrice: 1, sellingPrice: 2, stockQuantity: 0 });
    expect((await del(`/products/${gone.id}`, t)).status).toBe(200);

    const rows = [
      { name: "Fine Item", sellingPrice: "10" },                                   // 1 ok
      { name: "", sellingPrice: "10" },                                            // 2 no name
      { name: "Bad Price", sellingPrice: "12.345" },                               // 3 too many decimals
      { name: "Neg Stock", sellingPrice: "5", stockQuantity: "-1" },               // 4 negative
      { name: "Letters", sellingPrice: "abc" },                                    // 5 not a number
      { name: "No Price" },                                                        // 6 price missing
      { name: "Dupe SKU", sku: "ex-1", sellingPrice: "5" },                        // 7 existing sku (case-insensitive)
      { name: "Dupe Barcode", barcode: "999", sellingPrice: "5" },                 // 8 existing barcode
      { name: "Reuses archived sku", sku: "OLD-1", sellingPrice: "5" },            // 9 archived sku
      { name: "existing item", sellingPrice: "5" },                                // 10 existing name
      { name: "Twin", sku: "T-1", sellingPrice: "5" },                             // 11 ok
      { name: "Twin 2", sku: "T-1", sellingPrice: "5" },                           // 12 repeated in file
      { name: "x".repeat(300), sellingPrice: "5" },                                // 13 too long
    ];
    const res = await post("/import/products", t, { rows });
    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
    const where = (res.body.data.errors as any[]).map((e) => `${e.row}:${e.field}`).sort();
    expect(where).toEqual(["10:Name", "12:SKU", "13:Name", "2:Name", "3:Selling price", "4:Opening stock", "5:Selling price", "6:Selling price", "7:SKU", "8:Barcode", "9:SKU"].sort());
    expect(res.body.data).toMatchObject({ total: 13, created: 0 });
    expect((res.body.data.errors as any[]).find((e) => e.row === 4).message).toBe("cannot be negative");
    // the two good rows were not created either
    expect(await count("products", t.businessId)).toBe(2);
  });

  it("re-sending the same file is refused instead of duplicating the catalogue", async () => {
    const t = await registerTenant("Resend Shop");
    const rows = [{ name: "Paint", sku: "P-1", sellingPrice: "760" }];
    expect((await post("/import/products", t, { rows })).status).toBe(201);
    expect((await post("/import/products", t, { rows })).status).toBe(422);
    expect(await count("products", t.businessId)).toBe(1);
  });

  it("limits the file, needs permission and respects business boundaries", async () => {
    const a = await registerTenant("Shop A");
    const b = await registerTenant("Shop B");
    expect((await post("/import/products", a, { rows: [] })).status).toBe(400);
    expect((await post("/import/products", a, { rows: "nope" })).status).toBe(400);
    expect((await post("/import/products", a, { rows: Array.from({ length: 501 }, (_, i) => ({ name: `P${i}`, sellingPrice: "1" })) })).status).toBe(400);
    expect((await post("/import/products", undefined, { rows: [{ name: "x", sellingPrice: "1" }] })).status).toBe(401);

    const cashier = await addEmployee(a, "Cashier");
    expect((await post("/import/products", cashier, { rows: [{ name: "x", sellingPrice: "1" }] })).status).toBe(403);
    expect((await post("/import/customers", cashier, { rows: [{ name: "x" }] })).status).toBe(403);

    // the same SKU in another business is fine
    expect((await post("/import/products", a, { rows: [{ name: "Shared", sku: "S-1", sellingPrice: "1" }] })).status).toBe(201);
    expect((await post("/import/products", b, { rows: [{ name: "Shared", sku: "S-1", sellingPrice: "1" }] })).status).toBe(201);
    expect(await count("products", a.businessId)).toBe(1);
    expect(await count("products", b.businessId)).toBe(1);
  });

  it("imports customers; refuses bad emails, repeated phones and numbers already on file", async () => {
    const t = await registerTenant("Customer Import");
    const ok = await post("/import/customers", t, {
      rows: [
        { name: "Mama Njeri", phone: "0722 000 111", creditLimit: "5,000", taxNumber: "A001234567Z" },
        { name: "Brian", phone: "0733000222", email: "brian@example.com", address: "Rongai" },
        { name: "Walk-in regular" },
      ],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const list = (await get("/customers", t)).body.data;
    expect(list).toHaveLength(3);
    expect(list.find((c: any) => c.name === "Mama Njeri")).toMatchObject({ creditLimit: "5000.00", balance: "0.00", taxNumber: "A001234567Z" });

    const bad = await post("/import/customers", t, {
      rows: [
        { name: "A", email: "not-an-email" },          // 1
        { name: "B", phone: "0722000111" },            // 2 already on file (spaces ignored)
        { name: "C", phone: "0744000333" },            // ok
        { name: "D", phone: "0744 000 333" },          // 4 repeated in file
        { phone: "0755000444" },                       // 5 no name
        { name: "E", creditLimit: "1.234" },           // 6 bad credit limit
      ],
    });
    expect(bad.status).toBe(422);
    expect((bad.body.data.errors as any[]).map((e) => `${e.row}:${e.field}`).sort()).toEqual(["1:Email", "2:Phone", "4:Phone", "5:Name", "6:Credit limit"].sort());
    expect(await count("customers", t.businessId)).toBe(3);
  });
});

describe("CSV price update for existing products", () => {
  beforeAll(resetData);
  const price = async (t: any, sku: string) => { const p = (await get("/products", t)).body.data.find((x: any) => x.sku === sku); return [Number(p.sellingPrice), Number(p.costPrice)]; };

  it("previews old and new prices, saves nothing on a preview, then updates only prices and audits each change", async () => {
    const t = await registerTenant("Price Shop");
    await post("/import/products", t, { rows: [
      { name: "Perfume A", sku: "PA", costPrice: "1000", sellingPrice: "2500", stockQuantity: "5" },
      { name: "Perfume B", sku: "PB", costPrice: "1200", sellingPrice: "2500", stockQuantity: "3" },
      { name: "Perfume C", sku: "PC", costPrice: "900", sellingPrice: "2000", stockQuantity: "2" },
    ] });
    const movementsBefore = await count("inventory_movements", t.businessId);
    const rows = [
      { sku: "pa", sellingPrice: "3,000" },                  // matched by SKU, any case
      { name: "perfume b", sellingPrice: "2800", costPrice: "1500" }, // matched by name, below-cost not an error
      { sku: "PC", sellingPrice: "2000" },                    // same price: unchanged
    ];
    const dry = await post("/import/prices", t, { rows, dryRun: true });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect(dry.body.data.changes).toHaveLength(2);
    expect(dry.body.data.unchanged).toBe(1);
    expect(dry.body.data.changes[0]).toMatchObject({ sku: "PA", oldSelling: "2500.00", newSelling: "3000.00", belowCost: false });
    expect(await price(t, "PA")).toEqual([2500, 1000]);      // preview saved nothing

    const res = await post("/import/prices", t, { rows });
    expect(res.status).toBe(201); expect(res.body.data.created).toBe(2);
    expect(await price(t, "PA")).toEqual([3000, 1000]);
    expect(await price(t, "PB")).toEqual([2800, 1500]);
    expect(await price(t, "PC")).toEqual([2000, 900]);
    expect(await count("inventory_movements", t.businessId)).toBe(movementsBefore); // stock untouched
    const audit = await query(`select details from audit_logs where business_id = $1 and action = 'product.price_update' order by id`, [t.businessId]);
    expect(audit).toHaveLength(2);
    expect((audit[0] as any).details.selling).toEqual({ from: "2500.00", to: "3000.00" });
  });

  it("changes nothing when any row is wrong", async () => {
    const t = await registerTenant("Price Shop 2");
    await post("/import/products", t, { rows: [{ name: "Item", sku: "IT", costPrice: "10", sellingPrice: "20" }] });
    const bad = await post("/import/prices", t, { rows: [
      { sku: "IT", sellingPrice: "99" },
      { sku: "NOPE", sellingPrice: "5" },          // unknown product
      { sku: "IT", sellingPrice: "50" },           // same product twice
      { name: "Item" },                            // no price given
      { sku: "IT2", sellingPrice: "-4" },
    ] });
    expect(bad.status).toBe(422);
    expect((bad.body.data.errors as any[]).map((e) => `${e.row}:${e.field}`)).toEqual(expect.arrayContaining(["2:SKU", "3:Product", "4:Selling price"]));
    expect(await price(t, "IT")).toEqual([20, 10]);
  });

  it("needs permission to manage products", async () => {
    const owner = await registerTenant("Price Shop 3");
    const cashier = await addEmployee(owner, "cashier");
    const r = await post("/import/prices", cashier, { rows: [{ sku: "X", sellingPrice: "1" }] });
    expect(r.status).toBe(403);
  });
});

describe("large product import", () => {
  beforeAll(resetData);
  it("imports 300 products with opening stock quickly, with matching stock and movements", async () => {
    const t = await registerTenant("Big Import Shop");
    const rows = Array.from({ length: 300 }, (_, i) => ({ name: `Item ${i}`, sku: `S${i}`, sellingPrice: "2500", stockQuantity: String((i % 7) + (i % 5 === 0 ? 0 : 1)), category: i % 2 ? "Men's" : "Women's" }));
    const started = Date.now();
    const res = await post("/import/products", t, { rows: rows.slice(0, 300) });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(201);
    expect(Date.now() - started).toBeLessThan(5000);
    const withStock = rows.filter((r) => Number(r.stockQuantity) > 0);
    expect(await count("products", t.businessId)).toBe(300);
    expect(await count("inventory_movements", t.businessId)).toBe(withStock.length);
    const products = (await get("/products", t)).body.data;
    for (const r of [rows[1]!, rows[10]!, rows[299]!]) expect(Number(products.find((p: any) => p.sku === r.sku).stockQuantity)).toBe(Number(r.stockQuantity));
    expect(await ledgerViolations()).toEqual([]);
  });
});
