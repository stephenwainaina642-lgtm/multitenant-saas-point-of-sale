import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { personName, phoneNumber } from "../lib/validate.js";
import { requirePublicId } from "../lib/public-id.js";
import { centsToString, decimalToCents, parseMoney } from "../lib/money.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_CENTS = 999_999_999_999n;

export type CustomerData = {
  name?: unknown; phone?: unknown; email?: unknown; address?: unknown;
  notes?: unknown; taxNumber?: unknown; creditLimit?: unknown; shaMemberNo?: unknown;
};

/** SHA numbers ride beside the parsed fields: that column is handled with raw SQL, not the generated client. */
const shaPending = new WeakMap<object, string | null>();

function text(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new AppError(400, `${field} must be text`);
  const t = value.trim();
  if (t.length > max) throw new AppError(400, `${field} must be at most ${max} characters`);
  return t || null;
}

/** Validates the fields that were supplied; `partial` allows omitting the name. */
function parse(data: CustomerData, partial: boolean) {
  const out: Record<string, unknown> = {};
  if (data.name !== undefined || !partial) {
    const name = text(data.name, "Name", 255);
    if (!name) throw new AppError(400, "Customer name is required");
    out.name = personName(name, "Customer name");
  }
  if (data.phone !== undefined) out.phone = phoneNumber(text(data.phone, "Phone", 50) ?? "");
  if (data.email !== undefined) {
    const email = text(data.email, "Email", 255);
    if (email && !EMAIL_PATTERN.test(email)) throw new AppError(400, "Enter a valid email address");
    out.email = email;
  }
  if (data.address !== undefined) out.address = text(data.address, "Address", 1000);
  if (data.notes !== undefined) out.notes = text(data.notes, "Notes", 2000);
  if (data.taxNumber !== undefined) {
    // A customer's KRA PIN goes on their receipts and invoices, so a mistyped one is refused (letter, 9 digits, letter).
    const pin = text(data.taxNumber, "KRA PIN", 100)?.replace(/\s+/g, "").toUpperCase() ?? null;
    if (pin && !/^[A-Z][0-9]{9}[A-Z]$/.test(pin)) throw new AppError(400, "KRA PIN must be a letter, 9 digits and a letter, like A123456789B");
    out.taxNumber = pin;
  }
  if (data.shaMemberNo !== undefined) {
    const sha = text(data.shaMemberNo, "SHA member number", 60)?.replace(/\s+/g, "").toUpperCase() ?? null;
    if (sha && !/^[A-Z0-9/-]{4,60}$/.test(sha)) throw new AppError(400, "SHA member number can only have letters, digits, / and -");
    shaPending.set(out, sha);
  }
  if (data.creditLimit !== undefined) {
    const cents = parseMoney(data.creditLimit, "Credit limit");
    if (cents < 0n || cents > MAX_CENTS) throw new AppError(400, "Credit limit is out of range");
    out.creditLimit = centsToString(cents);
  }
  return out;
}

async function shaOf(businessId: string, ids: string[]) {
  if (ids.length === 0) return new Map<string, string | null>();
  const rows = await prisma.$queryRaw<{ id: string; sha: string | null }[]>`select public_id::text as id, sha_member_no as sha from customers where business_id = ${BigInt(businessId)} and public_id = any(${ids}::uuid[])`;
  return new Map(rows.map((r) => [r.id, r.sha]));
}

function format(r: {
  publicId: string; name: string; phone: string | null; email: string | null; address: string | null;
  notes: string | null; taxNumber: string | null; balance: { toFixed(d: number): string }; creditLimit: { toFixed(d: number): string };
  isActive: boolean; createdAt: Date;
}) {
  return {
    id: r.publicId, name: r.name, phone: r.phone, email: r.email, address: r.address,
    notes: r.notes, taxNumber: r.taxNumber, balance: r.balance.toFixed(2), creditLimit: r.creditLimit.toFixed(2),
    isActive: r.isActive, createdAt: r.createdAt, shaMemberNo: null as string | null,
  };
}

async function findOwn(businessId: string, idText: string) {
  const publicId = requirePublicId(idText, "A valid customer ID is required");
  const row = await prisma.customer.findFirst({
    where: { publicId, businessId: BigInt(businessId), isActive: true },
  });
  if (!row) throw new AppError(404, "Customer not found");
  return row;
}

export async function getBusinessCustomers(businessId: string) {
  const rows = await prisma.customer.findMany({
    where: { businessId: BigInt(businessId), isActive: true },
    orderBy: { createdAt: "desc" },
  });
  const sha = await shaOf(businessId, rows.map((r) => r.publicId));
  return rows.map((r) => ({ ...format(r), shaMemberNo: sha.get(r.publicId) ?? null }));
}

export async function createBusinessCustomer(businessId: string, data: CustomerData) {
  const fields = parse(data, false) as any;
  const created = await prisma.customer.create({ data: { ...fields, businessId: BigInt(businessId) } });
  const sha = shaPending.get(fields) ?? null;
  if (sha) await prisma.$executeRaw`update customers set sha_member_no = ${sha} where id = ${created.id}`;
  return { ...format(created), shaMemberNo: sha };
}

export async function updateBusinessCustomer(businessId: string, idText: string, data: CustomerData) {
  const row = await findOwn(businessId, idText);
  const fields = parse(data, true) as any;
  const updated = await prisma.customer.update({ where: { id: row.id }, data: fields });
  if (shaPending.has(fields)) await prisma.$executeRaw`update customers set sha_member_no = ${shaPending.get(fields) ?? null} where id = ${row.id}`;
  return { ...format(updated), shaMemberNo: (await shaOf(businessId, [updated.publicId])).get(updated.publicId) ?? null };
}

export async function deleteBusinessCustomer(businessId: string, idText: string) {
  const row = await findOwn(businessId, idText);
  if (decimalToCents(row.balance) !== 0n) {
    throw new AppError(409, "This customer has an outstanding balance. Settle it before archiving");
  }
  const archived = await prisma.customer.update({ where: { id: row.id }, data: { isActive: false } });
  return { id: archived.publicId, name: archived.name, isActive: archived.isActive };
}
