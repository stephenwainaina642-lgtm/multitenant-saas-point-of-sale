import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { get, post, put } from "../support/http.js";
import { addEmployee, registerTenant, type Tenant } from "../support/seed.js";

const iso = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe("hotel: reservations and the room calendar", () => {
  let owner: Tenant, other: Tenant;
  const book = (room: string, from: number, to: number, extra: Record<string, unknown> = {}, t: Tenant = owner) =>
    post("/hotel/reservations", t, { roomName: room, checkIn: iso(from), checkOut: iso(to), guestName: `Guest ${room}`, phone: "0711000222", ratePerNight: 3500, ...extra });

  beforeAll(async () => {
    await resetData();
    owner = await registerTenant("Booking Hotel", "hotel");
    other = await registerTenant("Other Booking Hotel", "hotel");
  }, 60_000);

  it("books a room, shows nights and total, and creates the guest as a customer", async () => {
    const r = await book("201", 3, 6, { depositExpected: 2000, guests: 2 });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data).toMatchObject({ roomName: "201", nights: 3, total: "10500.00", status: "booked", depositExpected: "2000.00", guests: 2, guestName: "Guest 201" });
    expect(Number((await query<any>(`select count(*)::int n from customers where name = 'Guest 201'`))[0].n)).toBe(1);
  });

  it("refuses overlapping bookings for the same room (any letter case) but allows back-to-back and other rooms", async () => {
    expect((await book("202", 3, 6)).status).toBe(201);
    const clash = await book("202", 5, 8);
    expect(clash.status).toBe(409);
    expect(clash.body.message).toMatch(/already booked by Guest 202/);
    expect((await book("202".toLowerCase(), 4, 5)).status).toBe(409);
    expect((await book("202", 6, 8)).status).toBe(201); // check-out day of one is check-in day of the next
    expect((await book("203", 5, 8)).status).toBe(201);
  });

  it("validates dates, guests and money", async () => {
    expect((await book("204", 5, 5)).status).toBe(400);
    expect((await book("204", 6, 5)).status).toBe(400);
    expect((await book("204", -5, -1)).status).toBe(400);
    expect((await post("/hotel/reservations", owner, { roomName: "204", checkIn: "nonsense", checkOut: iso(3), guestName: "X" })).status).toBe(400);
    expect((await book("204", 2, 4, { guests: 0 })).status).toBe(400);
    expect((await book("204", 2, 4, { ratePerNight: -5 })).status).toBe(400);
    expect((await post("/hotel/reservations", owner, { roomName: "204", checkIn: iso(2), checkOut: iso(4) })).status).toBe(400); // no guest
  });

  it("a changed booking is checked against the others; a cancelled booking frees the room", async () => {
    const a = (await book("210", 10, 12)).body.data.id;
    const b = (await book("210", 12, 14)).body.data.id;
    expect((await put(`/hotel/reservations/${b}`, owner, { checkIn: iso(11) })).status).toBe(409);
    expect((await put(`/hotel/reservations/${b}`, owner, { checkOut: iso(15), notes: "late arrival" })).body.data).toMatchObject({ nights: 3, notes: "late arrival" });
    expect((await post(`/hotel/reservations/${a}/cancel`, owner, {})).body.data.status).toBe("cancelled");
    expect((await book("210", 10, 12)).status).toBe(201);
    expect((await post(`/hotel/reservations/${a}/cancel`, owner, {})).status).toBe(409);
    expect((await put(`/hotel/reservations/${a}`, owner, { notes: "x" })).status).toBe(409);
  });

  it("the calendar lists rooms, marks each booked night, and flags today's arrivals", async () => {
    const c = (await get(`/hotel/calendar?days=14`, owner)).body.data;
    expect(c.days).toHaveLength(14);
    expect(c.rooms).toEqual(expect.arrayContaining(["201", "202", "203", "210"]));
    expect(c.cells["201"][iso(3)]).toMatchObject({ kind: "booked", guest: "Guest 201", first: true });
    expect(c.cells["201"][iso(4)]).toMatchObject({ kind: "booked", first: false });
    expect(c.cells["201"][iso(6)]).toBeUndefined(); // check-out day is free
    expect(c.cells["201"][iso(2)]).toBeUndefined();
    await book("220", 0, 2);
    const again = (await get(`/hotel/calendar`, owner)).body.data;
    expect(again.arrivalsDue.map((r: any) => r.roomName)).toContain("220");
  });

  it("checking in a booking makes a normal stay, links it, and blocks double check-in", async () => {
    const list = (await get(`/hotel/reservations?status=booked`, owner)).body.data;
    const r = list.find((x: any) => x.roomName === "220");
    expect((await post(`/hotel/reservations/${list.find((x: any) => x.roomName === "201").id}/check-in`, owner, {})).status).toBe(409); // starts in 3 days
    const ci = await post(`/hotel/reservations/${r.id}/check-in`, owner, { creditLimit: 4000, deposit: { amount: 1000, method: "cash" } });
    expect(ci.status, JSON.stringify(ci.body)).toBe(200);
    expect(ci.body.data.reservation).toMatchObject({ status: "checked_in" });
    expect(ci.body.data.reservation.stayId).toBe(ci.body.data.stay.id);
    expect(ci.body.data.stay.status).toBe("in_house");
    expect((await post(`/hotel/reservations/${r.id}/check-in`, owner, {})).status).toBe(409);
    const stays = (await get(`/hotel/stays`, owner)).body.data;
    expect(stays.some((s: any) => s.roomName === "220")).toBe(true);
    const cal = (await get(`/hotel/calendar`, owner)).body.data;
    expect(cal.cells["220"][iso(0)]).toMatchObject({ kind: "checked_in" });
    // A room with a guest in it now cannot be booked from today.
    const blocked = await book("220", 0, 1);
    expect(blocked.status).toBe(409);
  });

  it("an in-house walk-in blocks a booking that starts today, but a later booking is fine", async () => {
    expect((await post("/hotel/stays", owner, { roomName: "230", guestName: "Walk In" })).status).toBe(201);
    expect((await book("230", 0, 2)).status).toBe(409);
    expect((await book("230", 5, 7)).status).toBe(201);
  });

  it("no-show closes a waiting booking", async () => {
    const id = (await book("240", 1, 2)).body.data.id;
    expect((await post(`/hotel/reservations/${id}/no-show`, owner, {})).body.data.status).toBe("no_show");
    expect((await book("240", 1, 2)).status).toBe(201);
  });

  it("is limited to people with hotel.stays, and each business only sees its own", async () => {
    const cashier = await addEmployee(owner, "cashier");
    expect((await get(`/hotel/reservations`, cashier)).status).toBe(403);
    expect((await post(`/hotel/reservations`, cashier, { roomName: "1", checkIn: iso(1), checkOut: iso(2), guestName: "x" })).status).toBe(403);
    const id = (await book("250", 20, 22)).body.data.id;
    expect((await get(`/hotel/reservations/${id}`, other)).status).toBe(404);
    expect((await post(`/hotel/reservations/${id}/cancel`, other, {})).status).toBe(404);
    expect((await get(`/hotel/reservations`, other)).body.data).toEqual([]);
    expect((await book("250", 20, 22, {}, other)).status).toBe(201); // same room name in another business is independent
  });

  it("two people booking the same room at the same moment: only one wins", async () => {
    const results = await Promise.all([book("260", 30, 33), book("260", 31, 34), book("260", 32, 35)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it("needs the Rooms module", async () => {
    const shop = await registerTenant("Plain Shop");
    const r = await get(`/hotel/reservations`, shop);
    expect(r.status).toBe(403);
  });
});
