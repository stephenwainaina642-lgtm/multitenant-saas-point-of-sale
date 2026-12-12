import { phoneNumber, validPersonName } from "../lib/validate.js";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { centsToString, milliToString, parseMoney, parseQuantity } from "../lib/money.js";

/** Rows per upload: keeps one request small and its validation report readable. */
export const MAX_IMPORT_ROWS = 500;

const MAX_CENTS = 999_999_999_999n;
const MAX_MILLI = 999_999_999_999n;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type RowError = { row: number; field: string; message: string };
export type PriceChange = { row: number; name: string; sku: string | null; oldSelling: string; newSelling: string; oldCost: string; newCost: string; belowCost: boolean };
export type ImportResult = { dryRun: boolean; total: number; valid: number; created: number; errors: RowError[]; newCategories?: string[]; changes?: PriceChange[]; unchanged?: number; skipped?: number; skippedNames?: string[] };

type Raw = Record<string, unknown>;

function rowsOf(input: unknown): Raw[] {
  if (!Array.isArray(input) || input.length === 0) throw new AppError(400, "Provide at least one row to import");
  if (input.length > MAX_IMPORT_ROWS) throw new AppError(400, `Import at most ${MAX_IMPORT_ROWS} rows at a time`);
  return input.map((r) => (r && typeof r === "object" && !Array.isArray(r) ? (r as Raw) : {}));
}

/** Empty cells (spreadsheet blanks) count as "not given". */
function cell(row: Raw, key: string): string | undefined {
  const v = row[key];
  if (v === undefined || v === null) return undefined;
  const t = String(v).trim();
  return t === "" ? undefined : t;
}

class Collector {
  errors: RowError[] = [];
  constructor(private row: number) {}
  fail(field: string, message: string) { this.errors.push({ row: this.row, field, message }); }
  get count() { return this.errors.length; }
}

function text(c: Collector, row: Raw, key: string, label: string, max: number): string | null {
  const t = cell(row, key);
  if (t === undefined) return null;
  if (t.length > max) { c.fail(label, `must be at most ${max} characters`); return null; }
  return t;
}

function money(c: Collector, row: Raw, key: string, label: string, required: boolean): string | null {
  const t = cell(row, key);
  if (t === undefined) { if (required) c.fail(label, "is required"); return null; }
  try {
    const cents = parseMoney(t.replace(/,/g, ""), label);
    if (cents < 0n) { c.fail(label, "cannot be negative"); return null; }
    if (cents > MAX_CENTS) { c.fail(label, "is out of range"); return null; }
    return centsToString(cents);
  } catch (e) { c.fail(label, (e as Error).message.replace(new RegExp(`^${label}\\s*`, "i"), "")); return null; }
}

function qty(c: Collector, row: Raw, key: string, label: string): string | null {
  const t = cell(row, key);
  if (t === undefined) return null;
  try {
    const milli = parseQuantity(t.replace(/,/g, ""), label);
    if (milli < 0n) { c.fail(label, "cannot be negative"); return null; }
    if (milli > MAX_MILLI) { c.fail(label, "is out of range"); return null; }
    return milliToString(milli);
  } catch (e) { c.fail(label, (e as Error).message.replace(new RegExp(`^${label}\\s*`, "i"), "")); return null; }
}

// ---------------------------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------------------------

type ProductRow = {
  name: string; sku: string | null; barcode: string | null; description: string | null;
  costPrice: string; sellingPrice: string; stockQuantity: string; minimumStock: string; unitOfMeasure: string; taxClass: string; category: string | null; tracksStock: boolean;
};

/** With skipExisting, a row whose name, SKU or barcode already belongs to a product (active or archived) is left out instead of being an error. */
export async function importProducts(businessId: bigint, userId: bigint, input: unknown, dryRun: boolean, branchId?: bigint, options?: { skipExisting?: boolean }): Promise<ImportResult> {
  const raw = rowsOf(input);
  const skippedNames: string[] = [];
  let skipped = 0;
  const existing = await prisma.product.findMany({
    where: { businessId, isActive: true },
    select: { name: true, sku: true, barcode: true },
  });
  const taken = {
    name: new Set(existing.map((p) => p.name.toLowerCase())),
    sku: new Set(existing.filter((p) => p.sku).map((p) => p.sku!.toLowerCase())),
    barcode: new Set(existing.filter((p) => p.barcode).map((p) => p.barcode!.toLowerCase())),
  };
  // Also catch archived products: SKU and barcode are unique per business even when archived.
  const archived = await prisma.product.findMany({ where: { businessId, isActive: false }, select: { sku: true, barcode: true } });
  for (const p of archived) {
    if (p.sku) taken.sku.add(p.sku.toLowerCase());
    if (p.barcode) taken.barcode.add(p.barcode.toLowerCase());
  }

  const seen = { name: new Set<string>(), sku: new Set<string>(), barcode: new Set<string>() };
  const errors: RowError[] = [];
  const good: ProductRow[] = [];
  // Tax classes: the three built-in ones, plus this business's own rates (matched by name or code).
  const norm = (v: string) => v.toLowerCase().replace(/[\s-]+/g, "_");
  const classes = new Map<string, string>([["standard", "standard"], ["zero_rated", "zero_rated"], ["exempt", "exempt"]]);
  for (const r of await prisma.taxRate.findMany({ where: { businessId }, select: { code: true, name: true } })) {
    classes.set(norm(r.name), r.code);
    classes.set(norm(r.code), r.code);
  }

  raw.forEach((row, i) => {
    const c = new Collector(i + 1);
    const name = text(c, row, "name", "Name", 255);
    if (!name && cell(row, "name") === undefined) c.fail("Name", "is required");
    const sku = text(c, row, "sku", "SKU", 100);
    const barcode = text(c, row, "barcode", "Barcode", 100);
    if (options?.skipExisting && ((name && taken.name.has(name.toLowerCase())) || (sku && taken.sku.has(sku.toLowerCase())) || (barcode && taken.barcode.has(barcode.toLowerCase())))) {
      skipped += 1;
      if (skippedNames.length < 20) skippedNames.push(name ?? sku ?? barcode ?? `row ${i + 1}`);
      return;
    }
    const description = text(c, row, "description", "Description", 2000);
    const unit = text(c, row, "unitOfMeasure", "Unit of measure", 50) ?? "piece";
    const category = text(c, row, "category", "Category", 150);
    const rawClass = norm(cell(row, "taxClass") ?? "standard");
    const taxClass = classes.get(rawClass) ?? "standard";
    if (!classes.has(rawClass)) c.fail("Tax class", "must be standard, zero rated, exempt or one of your own rates");
    const costPrice = money(c, row, "costPrice", "Cost price", false) ?? "0.00";
    const sellingPrice = money(c, row, "sellingPrice", "Selling price", true);
    const stockQuantity = qty(c, row, "stockQuantity", "Opening stock") ?? "0.000";
    const minimumStock = qty(c, row, "minimumStock", "Minimum stock") ?? "0.000";
    // Dishes and drinks made when ordered have no stock to count. Leave the column out for ordinary stocked goods.
    const madeRaw = cell(row, "madeToOrder");
    const made = madeRaw === undefined ? false : ["yes", "y", "true", "1"].includes(madeRaw.toLowerCase()) ? true : ["no", "n", "false", "0"].includes(madeRaw.toLowerCase()) ? false : (c.fail("Made to order", "must be yes or no"), false);
    if (made && Number(stockQuantity) > 0) c.fail("Opening stock", "must be empty or 0 for a made-to-order item, because it has no stock to count");

    for (const [key, label, value] of [["name", "Name", name], ["sku", "SKU", sku], ["barcode", "Barcode", barcode]] as const) {
      if (!value) continue;
      const k = value.toLowerCase();
      if (key !== "name" && /^\d(\.\d+)?e\+\d+$/i.test(value)) {
        c.fail(label, `"${value}" looks like a long number that a spreadsheet app shortened. Format that column as Text in your sheet, or leave it empty, then save the CSV again`);
        continue;
      }
      if (taken[key].has(k)) c.fail(label, `"${value}" already exists in this business`);
      else if (seen[key].has(k)) c.fail(label, `"${value}" appears more than once in this file`);
      seen[key].add(k);
    }

    if (c.count) errors.push(...c.errors);
    else good.push({ name: name!, sku, barcode, description, costPrice, sellingPrice: sellingPrice!, stockQuantity, minimumStock, unitOfMeasure: unit, taxClass, category, tracksStock: !made });
  });

  // Categories named in the file: existing ones are reused (any capitalisation), the rest are created on import.
  const known = await prisma.category.findMany({ where: { businessId }, select: { id: true, name: true } });
  const byName = new Map(known.map((k) => [k.name.toLowerCase(), k.id]));
  const newNames = new Map<string, string>();
  for (const p of good) {
    if (p.category && !byName.has(p.category.toLowerCase()) && !newNames.has(p.category.toLowerCase())) newNames.set(p.category.toLowerCase(), p.category);
  }

  const result: ImportResult = { dryRun, total: raw.length, valid: good.length, created: 0, errors, newCategories: [...newNames.values()], ...(skipped > 0 && { skipped, skippedNames }) };
  // All or nothing: a file with any problem creates nothing, so it can simply be fixed and re-sent.
  if (dryRun || errors.length || good.length === 0) return result;

  await prisma.$transaction(async (tx) => {
    for (const [key, name] of newNames) {
      byName.set(key, (await tx.category.create({ data: { businessId, name } })).id);
    }
    // Batched on purpose: a few queries for the whole file instead of several per product. Over a slow connection to a hosted
    // database (hundreds of round trips) the one-by-one version could run past the time limit and fail halfway.
    const created = await tx.product.createManyAndReturn({
      data: good.map(({ category, ...p }) => ({
        businessId, ...p, stockQuantity: "0.000", categoryId: category ? byName.get(category.toLowerCase()) ?? null : null, isActive: true,
      })),
      select: { id: true, name: true },
    });
    // Names are unique within the file (checked above), so they pair each new product with its opening stock.
    const idByName = new Map(created.map((c) => [c.name.toLowerCase(), c.id]));
    const withStock = good.map((p) => ({ id: idByName.get(p.name.toLowerCase())!, qty: p.stockQuantity })).filter((x) => Number(x.qty) > 0);
    if (withStock.length > 0) {
      // Opening stock goes into the branch the import was run in (Main when none is given).
      const target = branchId ?? (await tx.branch.findFirstOrThrow({ where: { businessId, isMain: true } })).id;
      await tx.$executeRaw`
        INSERT INTO branch_stock (branch_id, product_id, business_id, quantity)
        SELECT ${target}::bigint, t.product_id, ${businessId}::bigint, t.qty
        FROM unnest(${withStock.map((x) => x.id)}::bigint[], ${withStock.map((x) => x.qty)}::numeric[]) AS t(product_id, qty)
        ON CONFLICT (branch_id, product_id)
        DO UPDATE SET quantity = branch_stock.quantity + EXCLUDED.quantity, updated_at = now()`;
      await tx.inventoryMovement.createMany({
        data: withStock.map((x) => ({
          businessId, branchId: target, productId: x.id, type: "IN" as const, quantity: x.qty,
          reference: "OPENING-STOCK", notes: "Opening stock recorded by product import",
        })),
      });
    }
    await tx.auditLog.create({
      data: { businessId, userId, action: "product.import", entity: "product", details: { rows: good.length, newCategories: [...newNames.values()] } },
    });
  }, { timeout: 60_000 });
  result.created = good.length;
  return result;
}

// ---------------------------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------------------------

export async function importCustomers(businessId: bigint, userId: bigint, input: unknown, dryRun: boolean): Promise<ImportResult> {
  const raw = rowsOf(input);
  const existing = await prisma.customer.findMany({ where: { businessId, isActive: true }, select: { phone: true } });
  const phones = new Set(existing.filter((c) => c.phone).map((c) => c.phone!.replace(/\s+/g, "")));
  const seen = new Set<string>();
  const errors: RowError[] = [];
  const good: { name: string; phone: string | null; email: string | null; address: string | null; taxNumber: string | null; notes: string | null; creditLimit: string }[] = [];

  raw.forEach((row, i) => {
    const c = new Collector(i + 1);
    const name = text(c, row, "name", "Name", 255);
    if (!name && cell(row, "name") === undefined) c.fail("Name", "is required");
    let phone = text(c, row, "phone", "Phone", 50);
    if (phone) {
      try { phone = phoneNumber(phone); } catch { c.fail("Phone", "must be exactly 10 digits"); phone = null; }
    }
    if (name && !validPersonName(name.trim())) c.fail("Name", "may only contain letters, spaces, apostrophes, hyphens and full stops");
    const email = text(c, row, "email", "Email", 255);
    if (email && !EMAIL_PATTERN.test(email)) c.fail("Email", "is not a valid email address");
    const address = text(c, row, "address", "Address", 1000);
    const taxNumber = text(c, row, "taxNumber", "Tax number", 100);
    const notes = text(c, row, "notes", "Notes", 2000);
    const creditLimit = money(c, row, "creditLimit", "Credit limit", false) ?? "0.00";

    if (phone) {
      const key = phone.replace(/\s+/g, "");
      if (phones.has(key)) c.fail("Phone", `"${phone}" already belongs to a customer in this business`);
      else if (seen.has(key)) c.fail("Phone", `"${phone}" appears more than once in this file`);
      seen.add(key);
    }

    if (c.count) errors.push(...c.errors);
    else good.push({ name: name!, phone, email, address, taxNumber, notes, creditLimit });
  });

  const result: ImportResult = { dryRun, total: raw.length, valid: good.length, created: 0, errors };
  if (dryRun || errors.length) return result;

  await prisma.$transaction(async (tx) => {
    await tx.customer.createMany({ data: good.map((g) => ({ businessId, ...g })) });
    await tx.auditLog.create({
      data: { businessId, userId, action: "customer.import", entity: "customer", details: { rows: good.length } },
    });
  }, { timeout: 60_000 });
  result.created = good.length;
  return result;
}


// ---------------------------------------------------------------------------------------------
// Prices of existing products
// ---------------------------------------------------------------------------------------------

/**
 * Changes the selling and/or cost price of products that already exist, matched by SKU (or by exact name when the row has
 * no SKU). Nothing else about a product is touched. A dry run only reports old and new prices; a real run is all-or-nothing
 * and leaves one audit entry per product with the old and new prices.
 */
export async function importPrices(businessId: bigint, userId: bigint, input: unknown, dryRun: boolean): Promise<ImportResult> {
  const raw = rowsOf(input);
  const products = await prisma.product.findMany({
    where: { businessId, isActive: true },
    select: { id: true, name: true, sku: true, costPrice: true, sellingPrice: true },
  });
  const bySku = new Map(products.filter((p) => p.sku).map((p) => [p.sku!.toLowerCase(), p]));
  const byName = new Map(products.map((p) => [p.name.toLowerCase(), p]));
  const fmt = (v: unknown) => centsToString(parseMoney(String(v), "Price"));

  const errors: RowError[] = [];
  const seen = new Set<bigint>();
  const changes: (PriceChange & { id: bigint })[] = [];
  let unchanged = 0;

  raw.forEach((row, i) => {
    const c = new Collector(i + 1);
    const sku = cell(row, "sku");
    const name = cell(row, "name");
    const product = sku ? bySku.get(sku.toLowerCase()) : name ? byName.get(name.toLowerCase()) : undefined;
    if (!sku && !name) c.fail("SKU or name", "is required to find the product");
    else if (!product) c.fail(sku ? "SKU" : "Name", `"${sku ?? name}" does not match any active product`);
    const selling = money(c, row, "sellingPrice", "Selling price", false);
    const cost = money(c, row, "costPrice", "Cost price", false);
    if (selling === null && cost === null && !c.count) c.fail("Selling price", "or cost price is required");
    if (product && seen.has(product.id)) c.fail("Product", `"${product.name}" appears more than once in this file`);
    if (c.count || !product) { errors.push(...c.errors); return; }
    seen.add(product.id);
    const oldSelling = fmt(product.sellingPrice), oldCost = fmt(product.costPrice);
    const newSelling = selling ?? oldSelling, newCost = cost ?? oldCost;
    if (newSelling === oldSelling && newCost === oldCost) { unchanged++; return; }
    changes.push({
      id: product.id, row: i + 1, name: product.name, sku: product.sku, oldSelling, newSelling, oldCost, newCost,
      belowCost: parseMoney(newSelling, "Price") < parseMoney(newCost, "Price"),
    });
  });

  const result: ImportResult = { dryRun, total: raw.length, valid: changes.length + unchanged, created: 0, errors, unchanged, changes: changes.map(({ id: _id, ...c }) => c) };
  if (errors.length || dryRun || changes.length === 0) return result;

  await prisma.$transaction(async (tx) => {
    // One statement for the whole file (not one per product), so it stays fast over a slow connection to a hosted database.
    await tx.$executeRaw`
      UPDATE products AS p SET selling_price = t.selling, cost_price = t.cost, updated_at = now()
      FROM unnest(${changes.map((c) => c.id)}::bigint[], ${changes.map((c) => c.newSelling)}::numeric[], ${changes.map((c) => c.newCost)}::numeric[]) AS t(id, selling, cost)
      WHERE p.id = t.id AND p.business_id = ${businessId}::bigint`;
    await tx.auditLog.createMany({
      data: changes.map((ch) => ({
        businessId, userId, action: "product.price_update", entity: "product", entityId: ch.id,
        details: { name: ch.name, sku: ch.sku, selling: { from: ch.oldSelling, to: ch.newSelling }, cost: { from: ch.oldCost, to: ch.newCost } },
      })),
    });
  }, { timeout: 60_000 });
  result.created = changes.length;
  return result;
}
