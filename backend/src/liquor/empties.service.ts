import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { isPublicId, requirePublicId } from "../lib/public-id.js";
import { centsToString, decimalToCents, parseMoney } from "../lib/money.js";

type Ctx = { businessId: bigint; userId: bigint };
type Tx = { $queryRaw: <T>(q: TemplateStringsArray, ...v: unknown[]) => Promise<T>; $executeRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<number> };
type Row = { id: string; name: string; deposit_amount: string; stock_on_hand: number; is_active: boolean };

const shape = (r: Row) => ({
  id: r.id, name: r.name, depositAmount: r.deposit_amount, stock: r.stock_on_hand,
  // What the empties on the shelf are worth in deposits, which the distributor refunds when they go back.
  heldValue: centsToString(decimalToCents(r.deposit_amount) * BigInt(r.stock_on_hand)),
});
const SELECT = `select public_id::text as id, name, deposit_amount::numeric(12,2)::text as deposit_amount, stock_on_hand, is_active from empty_types`;

const cleanName = (v: unknown) => {
  const name = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!name) throw new AppError(400, "Give the empties a name, for example \"Tusker crate\" or \"Beer bottle\"");
  if (name.length > 120) throw new AppError(400, "That name is too long");
  return name;
};
const cleanDeposit = (v: unknown) => {
  const cents = parseMoney(v ?? 0, "Deposit");
  if (cents < 0n || cents > 1_000_000_00n) throw new AppError(400, "The deposit must be between 0 and 1,000,000");
  return centsToString(cents);
};
const dupe = (e: unknown) => { if (String((e as Error).message).includes("empty_types_business_name_key")) throw new AppError(409, "You already have empties with that name"); throw e; };

export async function listEmpties(ctx: Pick<Ctx, "businessId">) {
  const rows = await prisma.$queryRawUnsafe<Row[]>(`${SELECT} where business_id = $1 and is_active order by name asc`, ctx.businessId);
  return rows.map(shape);
}

export async function createEmpty(ctx: Pick<Ctx, "businessId">, body: { name?: unknown; depositAmount?: unknown }) {
  const name = cleanName(body.name), deposit = cleanDeposit(body.depositAmount);
  try {
    const [r] = await prisma.$queryRaw<{ public_id: string }[]>`insert into empty_types (business_id, name, deposit_amount) values (${ctx.businessId}, ${name}, ${deposit}::numeric) returning public_id::text as public_id`;
    return (await listEmpties(ctx)).find((e) => e.id === r!.public_id)!;
  } catch (e) { return dupe(e); }
}

export async function updateEmpty(ctx: Pick<Ctx, "businessId">, idText: string, body: { name?: unknown; depositAmount?: unknown }) {
  const id = requirePublicId(idText, "Invalid empties id");
  const name = cleanName(body.name), deposit = cleanDeposit(body.depositAmount);
  try {
    const n = await prisma.$executeRaw`update empty_types set name = ${name}, deposit_amount = ${deposit}::numeric where public_id = ${id}::uuid and business_id = ${ctx.businessId} and is_active`;
    if (!n) throw new AppError(404, "Empties not found");
  } catch (e) { return dupe(e); }
  return (await listEmpties(ctx)).find((e) => e.id === id)!;
}

export async function archiveEmpty(ctx: Pick<Ctx, "businessId">, idText: string) {
  const id = requirePublicId(idText, "Invalid empties id");
  const n = await prisma.$executeRaw`update empty_types set is_active = false where public_id = ${id}::uuid and business_id = ${ctx.businessId} and is_active`;
  if (!n) throw new AppError(404, "Empties not found");
  return { deleted: true };
}

/** Adds to or takes from the empties held. The stock can never go below zero. */
async function move(tx: Tx, businessId: bigint, typeId: bigint, kind: string, change: number, userId: bigint, note: string | null, saleId: bigint | null, depositCents: bigint) {
  const n = await tx.$executeRaw`update empty_types set stock_on_hand = stock_on_hand + ${change} where id = ${typeId} and business_id = ${businessId} and stock_on_hand + ${change} >= 0`;
  if (!n) throw new AppError(409, "There are not that many empties in stock");
  await tx.$executeRaw`insert into empty_movements (business_id, empty_type_id, kind, change, deposit_amount, sale_id, note, created_by) values (${businessId}, ${typeId}, ${kind}, ${change}, ${centsToString(depositCents)}::numeric, ${saleId}, ${note}, ${userId})`;
}

export async function recordMovement(ctx: Ctx, idText: string, body: { kind?: unknown; quantity?: unknown; note?: unknown }) {
  const id = requirePublicId(idText, "Invalid empties id");
  const kind = String(body.kind ?? "");
  if (!["customer_return", "supplier_return", "adjustment"].includes(kind)) throw new AppError(400, "Choose what happened to the empties");
  const q = Number(body.quantity);
  if (!Number.isInteger(q) || q === 0 || Math.abs(q) > 100_000) throw new AppError(400, "Enter a whole number of empties");
  if (kind !== "adjustment" && q < 0) throw new AppError(400, "Enter a positive number of empties");
  const note = typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 200) : null;
  const [t] = await prisma.$queryRaw<{ id: bigint; deposit_amount: string }[]>`select id, deposit_amount::text from empty_types where public_id = ${id}::uuid and business_id = ${ctx.businessId} and is_active`;
  if (!t) throw new AppError(404, "Empties not found");
  const change = kind === "supplier_return" ? -q : q;
  await prisma.$transaction((tx) => move(tx as unknown as Tx, ctx.businessId, t.id, kind, change, ctx.userId, note, null, decimalToCents(t.deposit_amount)));
  return (await listEmpties(ctx)).find((e) => e.id === id)!;
}

export async function recentMovements(ctx: Pick<Ctx, "businessId">) {
  const rows = await prisma.$queryRaw<{ name: string; kind: string; change: number; note: string | null; created_at: Date; by: string | null }[]>`
    select t.name, m.kind, m.change, m.note, m.created_at, u.name as by from empty_movements m join empty_types t on t.id = m.empty_type_id left join users u on u.id = m.created_by
     where m.business_id = ${ctx.businessId} order by m.created_at desc, m.id desc limit 60`;
  return rows.map((r) => ({ name: r.name, kind: r.kind, change: r.change, note: r.note, at: r.created_at.toISOString(), by: r.by }));
}

export type EmptiesReturn = { rows: { typeId: bigint; qty: number; name: string; depositCents: bigint }[]; creditCents: bigint };

/** Works out the deposit refund for empties a customer hands back with a sale. Called inside the sale transaction. */
export async function prepareEmptiesReturn(tx: Tx, businessId: bigint, input: unknown): Promise<EmptiesReturn | null> {
  if (!Array.isArray(input) || input.length === 0) return null;
  if (input.length > 30) throw new AppError(400, "Too many kinds of empties on one sale");
  const rows: EmptiesReturn["rows"] = [];
  const seen = new Set<string>();
  for (const e of input as { id?: unknown; qty?: unknown }[]) {
    if (!e || !isPublicId(e.id)) throw new AppError(400, "Choose which empties the customer returned");
    const key = String(e.id).toLowerCase();
    if (seen.has(key)) throw new AppError(400, "List each kind of empties only once");
    seen.add(key);
    const qty = Number(e.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 10_000) throw new AppError(400, "Enter a whole number of empties returned");
    const [t] = await tx.$queryRaw<{ id: bigint; name: string; deposit_amount: string }[]>`select id, name, deposit_amount::text from empty_types where public_id = ${key}::uuid and business_id = ${businessId} and is_active`;
    if (!t) throw new AppError(404, "Those empties were not found");
    rows.push({ typeId: t.id, qty, name: t.name, depositCents: decimalToCents(t.deposit_amount) });
  }
  return { rows, creditCents: rows.reduce((s, r) => s + r.depositCents * BigInt(r.qty), 0n) };
}

export async function recordEmptiesReturn(tx: Tx, businessId: bigint, saleId: bigint, userId: bigint, prep: EmptiesReturn) {
  for (const r of prep.rows) await move(tx, businessId, r.typeId, "customer_return", r.qty, userId, "Returned with a sale", saleId, r.depositCents);
}
