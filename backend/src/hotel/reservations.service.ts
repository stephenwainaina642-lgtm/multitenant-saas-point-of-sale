import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { requirePublicId } from "../lib/public-id.js";
import { centsToString, parseMoney } from "../lib/money.js";
import { checkIn } from "./stays.service.js";

/**
 * Advance bookings. A booking holds a room for dates; two live bookings (booked or checked in) for the same room can never
 * overlap, and a room that has a guest in it today cannot be booked from today. Checking in a booking creates an ordinary stay.
 * Rooms are plain names, the same as on stays. Dates are the business's calendar days (no times).
 */
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown, label: string) => {
  const s = typeof v === "string" ? v.trim() : "";
  if (!DAY.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`)) || new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) !== s) throw new AppError(400, `${label} must be a date like 2026-12-24`);
  return s;
};
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const nightsBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const text = (v: unknown, max: number, label: string, required = false) => {
  const t = String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim();
  if (required && !t) throw new AppError(400, `${label} is required`);
  if (t.length > max) throw new AppError(400, `${label} must be at most ${max} characters`);
  return t || null;
};
const money = (v: unknown, label: string) => {
  if (v === undefined || v === null || v === "") return "0.00";
  const c = parseMoney(v, label);
  if (c < 0n) throw new AppError(400, `${label} cannot be negative`);
  return centsToString(c);
};
async function today(businessId: bigint) {
  const [b] = await prisma.$queryRaw<{ d: string }[]>`select (now() at time zone coalesce(timezone, 'Africa/Nairobi'))::date::text as d from businesses where id = ${businessId}`;
  return b!.d;
}

type Row = { id: string; room: string; check_in: string; check_out: string; status: string; guests: number; rate: string; deposit: string; notes: string | null; guest: string; phone: string | null; stay: string | null };
const SELECT = `r.public_id::text as id, r.room_name as room, r.check_in::text as check_in, r.check_out::text as check_out, r.status, r.guests, r.rate_per_night::text as rate, r.deposit_expected::text as deposit, r.notes, c.name as guest, c.phone, st.public_id::text as stay`;
const shape = (r: Row) => ({
  id: r.id, roomName: r.room, checkIn: r.check_in, checkOut: r.check_out, nights: nightsBetween(r.check_in, r.check_out), status: r.status, guests: r.guests,
  ratePerNight: r.rate, total: centsToString(parseMoney(r.rate, "rate") * BigInt(nightsBetween(r.check_in, r.check_out))), depositExpected: r.deposit, notes: r.notes,
  guestName: r.guest, guestPhone: r.phone, stayId: r.stay,
});
async function load(businessId: bigint, idText: string) {
  const pid = requirePublicId(idText, "Invalid reservation");
  const [r] = await prisma.$queryRawUnsafe<(Row & { rid: bigint; customer_id: bigint; customer_public: string })[]>(
    `select r.id as rid, r.customer_id, cu.public_id::text as customer_public, ${SELECT} from hotel_reservations r join customers c on c.id = r.customer_id join customers cu on cu.id = r.customer_id left join hotel_stays st on st.id = r.stay_id where r.business_id = $1 and r.public_id = $2::uuid`, businessId, pid);
  if (!r) throw new AppError(404, "Reservation not found");
  return r;
}

/** Throws 409 when the room is not free for the dates. Run inside the business's booking lock. */
async function assertFree(tx: Tx, businessId: bigint, room: string, from: string, to: string, ignoreId: bigint | null, todayStr: string) {
  const [clash] = await tx.$queryRaw<{ guest: string; check_in: string; check_out: string }[]>`
    select c.name as guest, r.check_in::text, r.check_out::text from hotel_reservations r join customers c on c.id = r.customer_id
     where r.business_id = ${businessId} and lower(r.room_name) = lower(${room}) and r.status in ('booked','checked_in')
       and r.check_in < ${to}::date and r.check_out > ${from}::date and (${ignoreId}::bigint is null or r.id <> ${ignoreId}::bigint) limit 1`;
  if (clash) throw new AppError(409, `Room ${room} is already booked by ${clash.guest} from ${clash.check_in} to ${clash.check_out}`);
  if (from <= todayStr) {
    const [inHouse] = await tx.$queryRaw<{ guest: string }[]>`
      select c.name as guest from hotel_stays s join customers c on c.id = s.customer_id
       where s.business_id = ${businessId} and lower(s.room_name) = lower(${room}) and s.status = 'in_house'
         and not exists (select 1 from hotel_reservations r where r.stay_id = s.id and r.id = ${ignoreId}::bigint) limit 1`;
    if (inHouse) throw new AppError(409, `Room ${room} has ${inHouse.guest} staying in it now`);
  }
}
const lock = (tx: Tx, businessId: bigint) => tx.$executeRaw`select pg_advisory_xact_lock(${businessId * 1000n + 701n}::bigint)`;

type Body = { roomName?: unknown; checkIn?: unknown; checkOut?: unknown; customerId?: unknown; guestName?: unknown; phone?: unknown; email?: unknown; guests?: unknown; ratePerNight?: unknown; depositExpected?: unknown; notes?: unknown };

export async function createReservation(businessId: bigint, userId: bigint, body: Body) {
  const room = text(body.roomName, 40, "Room", true)!;
  const from = day(body.checkIn, "Check-in"), to = day(body.checkOut, "Check-out");
  if (to <= from) throw new AppError(400, "Check-out must be after check-in");
  if (nightsBetween(from, to) > 365) throw new AppError(400, "A booking can be at most 365 nights");
  const guests = body.guests === undefined || body.guests === "" ? 1 : Number(body.guests);
  if (!Number.isInteger(guests) || guests < 1 || guests > 50) throw new AppError(400, "Guests must be a whole number from 1 to 50");
  const rate = money(body.ratePerNight, "Rate per night"), deposit = money(body.depositExpected, "Deposit");
  const notes = text(body.notes, 300, "Notes");
  const t = await today(businessId);
  if (to <= t) throw new AppError(400, "That booking is entirely in the past");
  const id = await prisma.$transaction(async (tx) => {
    await lock(tx, businessId);
    let customerId: bigint;
    if (body.customerId) {
      const pid = requirePublicId(String(body.customerId), "Invalid guest");
      const [c] = await tx.$queryRaw<{ id: bigint; is_active: boolean }[]>`select id, is_active from customers where business_id = ${businessId} and public_id = ${pid}::uuid`;
      if (!c) throw new AppError(404, "Guest (customer) not found");
      if (!c.is_active) throw new AppError(409, "This customer is archived");
      customerId = c.id;
    } else {
      const name = text(body.guestName, 255, "Guest name", true)!;
      const [c] = await tx.$queryRaw<{ id: bigint }[]>`insert into customers (business_id, name, phone, email) values (${businessId}, ${name}, ${text(body.phone, 50, "Phone")}, ${text(body.email, 255, "Email")}) returning id`;
      customerId = c!.id;
    }
    await assertFree(tx, businessId, room, from, to, null, t);
    const [r] = await tx.$queryRaw<{ public_id: string; id: bigint }[]>`
      insert into hotel_reservations (business_id, customer_id, room_name, check_in, check_out, guests, rate_per_night, deposit_expected, notes, created_by)
      values (${businessId}, ${customerId}, ${room}, ${from}::date, ${to}::date, ${guests}, ${rate}::numeric, ${deposit}::numeric, ${notes}, ${userId}) returning public_id::text, id`;
    await tx.$executeRaw`insert into audit_logs (business_id, user_id, action, entity, entity_id, details) values (${businessId}, ${userId}, 'hotel.reservation_create', 'hotel_reservation', ${r!.id}, ${JSON.stringify({ room, from, to })}::jsonb)`;
    return r!.public_id;
  });
  return getReservation(businessId, id);
}

export async function getReservation(businessId: bigint, idText: string) { return shape(await load(businessId, idText)); }

export async function listReservations(businessId: bigint, q: { status?: unknown; from?: unknown; to?: unknown }) {
  const status = ["booked", "checked_in", "cancelled", "no_show"].includes(String(q.status)) ? String(q.status) : null;
  const t = await today(businessId);
  const from = q.from ? day(q.from, "From") : t, to = q.to ? day(q.to, "To") : addDays(from, 90);
  const rows = await prisma.$queryRawUnsafe<Row[]>(
    `select ${SELECT} from hotel_reservations r join customers c on c.id = r.customer_id left join hotel_stays st on st.id = r.stay_id
      where r.business_id = $1 and r.check_out > $2::date and r.check_in <= $3::date and ($4::text is null or r.status = $4) order by r.check_in, lower(r.room_name) limit 300`, businessId, from, to, status);
  return rows.map(shape);
}

export async function updateReservation(businessId: bigint, idText: string, body: Body) {
  const cur = await load(businessId, idText);
  if (cur.status !== "booked") throw new AppError(409, "Only a booking that is still waiting can be changed");
  const room = body.roomName === undefined ? cur.room : text(body.roomName, 40, "Room", true)!;
  const from = body.checkIn === undefined ? cur.check_in : day(body.checkIn, "Check-in"), to = body.checkOut === undefined ? cur.check_out : day(body.checkOut, "Check-out");
  if (to <= from) throw new AppError(400, "Check-out must be after check-in");
  const t = await today(businessId);
  await prisma.$transaction(async (tx) => {
    await lock(tx, businessId);
    await assertFree(tx, businessId, room, from, to, cur.rid, t);
    const guests = body.guests === undefined ? cur.guests : Number(body.guests);
    if (!Number.isInteger(guests) || guests < 1 || guests > 50) throw new AppError(400, "Guests must be a whole number from 1 to 50");
    await tx.$executeRaw`update hotel_reservations set room_name = ${room}, check_in = ${from}::date, check_out = ${to}::date, guests = ${guests},
      rate_per_night = ${body.ratePerNight === undefined ? cur.rate : money(body.ratePerNight, "Rate per night")}::numeric,
      deposit_expected = ${body.depositExpected === undefined ? cur.deposit : money(body.depositExpected, "Deposit")}::numeric,
      notes = ${body.notes === undefined ? cur.notes : text(body.notes, 300, "Notes")}, updated_at = now() where id = ${cur.rid}`;
  });
  return getReservation(businessId, idText);
}

async function close(businessId: bigint, userId: bigint, idText: string, status: "cancelled" | "no_show") {
  const cur = await load(businessId, idText);
  if (cur.status !== "booked") throw new AppError(409, "Only a booking that is still waiting can be cancelled");
  await prisma.$executeRaw`update hotel_reservations set status = ${status}, cancelled_at = now(), updated_at = now() where id = ${cur.rid}`;
  await prisma.$executeRaw`insert into audit_logs (business_id, user_id, action, entity, entity_id, details) values (${businessId}, ${userId}, ${"hotel.reservation_" + status}, 'hotel_reservation', ${cur.rid}, '{}'::jsonb)`;
  return getReservation(businessId, idText);
}
export const cancelReservation = (b: bigint, u: bigint, id: string) => close(b, u, id, "cancelled");
export const markNoShow = (b: bigint, u: bigint, id: string) => close(b, u, id, "no_show");

/** Turns a waiting booking into an ordinary in-house stay (same checks as a walk-in check-in). */
export async function checkInReservation(businessId: bigint, userId: bigint, idText: string, body: { creditLimit?: unknown; deposit?: unknown; notes?: unknown }) {
  const cur = await load(businessId, idText);
  if (cur.status !== "booked") throw new AppError(409, "This booking is not waiting for a guest");
  const t = await today(businessId);
  if (cur.check_in > t) throw new AppError(409, `This booking starts on ${cur.check_in}. Change the dates first to check the guest in early.`);
  const stay = await checkIn(businessId, userId, {
    roomName: cur.room, customerId: cur.customer_public, creditLimit: body.creditLimit, deposit: body.deposit, notes: body.notes ?? cur.notes,
  }) as { id: string };
  const [s] = await prisma.$queryRaw<{ id: bigint }[]>`select id from hotel_stays where public_id = ${stay.id}::uuid and business_id = ${businessId}`;
  await prisma.$executeRaw`update hotel_reservations set status = 'checked_in', stay_id = ${s!.id}, updated_at = now() where id = ${cur.rid}`;
  return { reservation: await getReservation(businessId, idText), stay };
}

/** Rooms by days. kind: booked (waiting), checked_in (guest in the room), free cells are absent. */
export async function calendar(businessId: bigint, q: { from?: unknown; days?: unknown }) {
  const t = await today(businessId);
  const from = q.from ? day(q.from, "From") : t;
  const days = Math.min(Math.max(Number(q.days) || 14, 1), 31);
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const end = addDays(from, days);
  const res = await prisma.$queryRawUnsafe<Row[]>(
    `select ${SELECT} from hotel_reservations r join customers c on c.id = r.customer_id left join hotel_stays st on st.id = r.stay_id
      where r.business_id = $1 and r.status in ('booked','checked_in') and r.check_in < $3::date and r.check_out > $2::date order by r.check_in`, businessId, from, end);
  const inHouse = await prisma.$queryRaw<{ room: string; guest: string; id: string; since: string }[]>`
    select s.room_name as room, c.name as guest, s.public_id::text as id, (s.checked_in_at at time zone 'UTC')::date::text as since from hotel_stays s join customers c on c.id = s.customer_id where s.business_id = ${businessId} and s.status = 'in_house'`;
  const known = await prisma.$queryRaw<{ room: string }[]>`
    select distinct room_name as room from (select room_name from hotel_stays where business_id = ${businessId} and checked_in_at > now() - interval '180 days'
      union select room_name from hotel_reservations where business_id = ${businessId} and status in ('booked','checked_in') and check_out >= ${t}::date) x order by 1`;
  const rooms = new Map<string, string>();
  for (const r of [...known.map((k) => k.room), ...inHouse.map((s) => s.room), ...res.map((r) => r.room)]) if (!rooms.has(r.toLowerCase())) rooms.set(r.toLowerCase(), r);
  const cells: Record<string, Record<string, { kind: string; guest: string; reservationId?: string | undefined; stayId?: string | undefined; first: boolean }>> = {};
  const put = (room: string, date: string, cell: { kind: string; guest: string; reservationId?: string | undefined; stayId?: string | undefined; first: boolean }) => { (cells[room] ??= {})[date] = cell; };
  for (const s of inHouse) if (!res.some((r) => r.stay === s.id)) put(rooms.get(s.room.toLowerCase())!, t, { kind: "checked_in", guest: s.guest, stayId: s.id, first: true });
  for (const r of res) {
    const name = rooms.get(r.room.toLowerCase())!;
    for (let d = r.check_in; d < r.check_out; d = addDays(d, 1)) if (d >= from && d < end) put(name, d, { kind: r.status, guest: r.guest, reservationId: r.id, stayId: r.stay ?? undefined, first: d === r.check_in });
  }
  const arrivals = res.filter((r) => r.status === "booked" && r.check_in <= t).map(shape);
  return { today: t, from, days: dates, rooms: [...rooms.values()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), cells, arrivalsDue: arrivals };
}
