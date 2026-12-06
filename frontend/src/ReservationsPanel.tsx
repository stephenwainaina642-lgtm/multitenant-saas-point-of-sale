import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, LogIn } from "lucide-react";
import { apiRequest } from "./api/client";
import { notify } from "./toast";
import { money } from "./money";

type Cell = { kind: "booked" | "checked_in"; guest: string; reservationId?: string; stayId?: string; first: boolean };
type Res = { id: string; roomName: string; checkIn: string; checkOut: string; nights: number; status: string; guests: number; ratePerNight: string; total: string; depositExpected: string; notes: string | null; guestName: string; guestPhone: string | null; stayId: string | null };
type Calendar = { today: string; from: string; days: string[]; rooms: string[]; cells: Record<string, Record<string, Cell>>; arrivalsDue: Res[] };
type Customer = { id: string; name: string; phone: string | null };

const tok = () => sessionStorage.getItem("pos_token") ?? "";
const biz = () => sessionStorage.getItem("pos_business_id") ?? "";
async function call<T>(path: string, method: "GET" | "POST" | "PUT" = "GET", body?: unknown) {
  const r = await apiRequest<T>(`/hotel${path}`, { method, token: tok(), businessId: biz(), ...(body !== undefined && { body }) });
  return r.data as T;
}
const fail = (e: unknown) => notify.error(e instanceof Error ? e.message : "Something went wrong.");
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const shortDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-KE", { weekday: "short", day: "numeric", timeZone: "UTC" });
const longDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-KE", { dateStyle: "medium", timeZone: "UTC" });
const STATUS: Record<string, string> = { booked: "Waiting", checked_in: "Checked in", cancelled: "Cancelled", no_show: "No-show" };

/** Advance bookings and a rooms-by-days calendar. Checking a booking in creates the normal stay (shown in Guests in house). */
export default function ReservationsPanel({ onChanged }: { onChanged: () => void }) {
  const [from, setFrom] = useState<string | null>(null);
  const [cal, setCal] = useState<Calendar | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [sel, setSel] = useState<Res | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ roomName: "", checkIn: "", checkOut: "", customerId: "", guestName: "", phone: "", guests: "1", ratePerNight: "", depositExpected: "", notes: "" });
  const [ci, setCi] = useState({ creditLimit: "", deposit: "" });

  const load = useCallback(async () => {
    try { setCal(await call<Calendar>(`/calendar?days=14${from ? `&from=${from}` : ""}`)); } catch (e) { fail(e); }
  }, [from]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { apiRequest<Customer[]>("/customers", { token: tok(), businessId: biz() }).then((r) => setCustomers(r.data as Customer[])).catch(() => setCustomers([])); }, []);

  const nights = useMemo(() => (form.checkIn && form.checkOut ? Math.round((Date.parse(form.checkOut) - Date.parse(form.checkIn)) / 86_400_000) : 0), [form.checkIn, form.checkOut]);
  const today = cal?.today ?? "";

  async function run<T>(fn: () => Promise<T>, done: (r: T) => void) {
    setBusy(true);
    try { done(await fn()); } catch (e) { fail(e); } finally { setBusy(false); }
  }
  function startBooking(room = "", date = "") {
    setForm({ roomName: room, checkIn: date || today, checkOut: date ? addDays(date, 1) : today ? addDays(today, 1) : "", customerId: "", guestName: "", phone: "", guests: "1", ratePerNight: "", depositExpected: "", notes: "" });
    setShowForm(true); setSel(null);
  }
  function save() {
    if (!form.roomName.trim()) return notify.error("Enter the room.");
    if (!form.customerId && !form.guestName.trim()) return notify.error("Choose a customer or enter the guest's name.");
    if (nights < 1) return notify.error("Check-out must be after check-in.");
    void run(() => call<Res>("/reservations", "POST", {
      roomName: form.roomName.trim(), checkIn: form.checkIn, checkOut: form.checkOut, guests: Number(form.guests) || 1,
      ...(form.customerId ? { customerId: form.customerId } : { guestName: form.guestName.trim(), phone: form.phone.trim() || undefined }),
      ...(form.ratePerNight && { ratePerNight: form.ratePerNight }), ...(form.depositExpected && { depositExpected: form.depositExpected }), ...(form.notes && { notes: form.notes }),
    }), (r) => { notify.success(`Room ${r.roomName} booked for ${r.guestName}.`); setShowForm(false); void load(); });
  }
  async function pick(cell: Cell) {
    if (!cell.reservationId) { notify.info?.(`Room is occupied by ${cell.guest}.`); return; }
    try { setSel(await call<Res>(`/reservations/${cell.reservationId}`)); setCi({ creditLimit: "", deposit: "" }); setShowForm(false); } catch (e) { fail(e); }
  }
  const act = (path: string, ok: string, body: unknown = {}) => sel && void run(() => call<unknown>(`/reservations/${sel.id}/${path}`, "POST", body), () => { notify.success(ok); setSel(null); void load(); onChanged(); });
  function checkIn(r: Res) {
    void run(() => call<unknown>(`/reservations/${r.id}/check-in`, "POST", {
      ...(ci.creditLimit && { creditLimit: ci.creditLimit }), ...(Number(ci.deposit) > 0 && { deposit: { amount: ci.deposit, method: "cash" } }),
    }), () => { notify.success(`${r.guestName} checked in to room ${r.roomName}.`); setSel(null); void load(); onChanged(); });
  }

  return (
    <section className="inventory-panel">
      <div className="hotel-row" style={{ justifyContent: "space-between" }}>
        <h2 style={{ margin: 0 }}><CalendarDays size={18} style={{ verticalAlign: -3, marginRight: 6 }} />Reservations</h2>
        <button type="button" className="pos-primary-button" onClick={() => startBooking()}>Book a room</button>
      </div>

      {cal && cal.arrivalsDue.length > 0 && (
        <div className="res-due">
          <strong>Arriving today or overdue</strong>
          {cal.arrivalsDue.map((r) => (
            <div className="hotel-row" key={r.id}>
              <span>Room {r.roomName} · {r.guestName} · {longDay(r.checkIn)}{r.checkIn < today ? " (late)" : ""}</span>
              <button type="button" className="pos-secondary-button" onClick={() => setSel(r)}><LogIn size={14} style={{ verticalAlign: -2, marginRight: 4 }} />Open</button>
            </div>
          ))}
        </div>
      )}

      <div className="hotel-row" style={{ margin: "10px 0" }}>
        <button type="button" className="pos-secondary-button" aria-label="Earlier" onClick={() => setFrom(addDays(cal?.from ?? today, -7))}><ChevronLeft size={16} /></button>
        <button type="button" className="pos-secondary-button" onClick={() => setFrom(null)}>Today</button>
        <button type="button" className="pos-secondary-button" aria-label="Later" onClick={() => setFrom(addDays(cal?.from ?? today, 7))}><ChevronRight size={16} /></button>
        <span className="inventory-muted">{cal ? `${longDay(cal.days[0]!)} to ${longDay(cal.days[cal.days.length - 1]!)}` : ""}</span>
      </div>

      {cal && cal.rooms.length === 0 ? <p className="inventory-muted">No rooms yet. Book your first room to start the calendar.</p> : cal && (
        <div className="res-scroll">
          <table className="res-grid">
            <thead><tr><th>Room</th>{cal.days.map((d) => <th key={d} className={d === today ? "today" : ""}>{shortDay(d)}</th>)}</tr></thead>
            <tbody>
              {cal.rooms.map((room) => (
                <tr key={room}>
                  <th scope="row">{room}</th>
                  {cal.days.map((d) => {
                    const c = cal.cells[room]?.[d];
                    return c ? (
                      <td key={d}><button type="button" className={`res-cell ${c.kind}`} title={`${c.guest} (${STATUS[c.kind]})`} onClick={() => void pick(c)}>{c.first ? c.guest.split(" ")[0] : ""}</button></td>
                    ) : (
                      <td key={d}><button type="button" className="res-cell free" aria-label={`Book room ${room} on ${longDay(d)}`} disabled={d < today} onClick={() => startBooking(room, d)} /></td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="inventory-muted" style={{ marginTop: 6 }}>Tap an empty day to book it. Tap a coloured day to open the booking. <span className="res-key booked" /> waiting <span className="res-key checked_in" /> in the room</p>
        </div>
      )}

      {showForm && (
        <div className="res-form">
          <h3 style={{ margin: "0 0 8px" }}>New booking</h3>
          <div className="hotel-row">
            <label className="inventory-field">Room<input list="res-rooms" value={form.roomName} maxLength={40} onChange={(e) => setForm({ ...form, roomName: e.target.value })} /></label>
            <datalist id="res-rooms">{cal?.rooms.map((r) => <option key={r} value={r} />)}</datalist>
            <label className="inventory-field">Check-in<input type="date" value={form.checkIn} min={today} onChange={(e) => setForm({ ...form, checkIn: e.target.value })} /></label>
            <label className="inventory-field">Check-out<input type="date" value={form.checkOut} min={form.checkIn || today} onChange={(e) => setForm({ ...form, checkOut: e.target.value })} /></label>
            <label className="inventory-field">Guests<input inputMode="numeric" value={form.guests} onChange={(e) => setForm({ ...form, guests: e.target.value })} /></label>
          </div>
          <div className="hotel-row">
            <label className="inventory-field">Existing customer
              <select value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })}><option value="">New guest</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.phone ? ` · ${c.phone}` : ""}</option>)}</select>
            </label>
            {!form.customerId && <>
              <label className="inventory-field">Guest name<input value={form.guestName} maxLength={255} onChange={(e) => setForm({ ...form, guestName: e.target.value })} /></label>
              <label className="inventory-field">Phone<input value={form.phone} maxLength={50} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
            </>}
          </div>
          <div className="hotel-row">
            <label className="inventory-field">Rate per night (KSh)<input inputMode="decimal" value={form.ratePerNight} onChange={(e) => setForm({ ...form, ratePerNight: e.target.value })} /></label>
            <label className="inventory-field">Deposit expected (KSh)<input inputMode="decimal" value={form.depositExpected} onChange={(e) => setForm({ ...form, depositExpected: e.target.value })} /></label>
            <label className="inventory-field">Notes<input value={form.notes} maxLength={300} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
          </div>
          {nights > 0 && <p className="inventory-muted">{nights} night{nights > 1 ? "s" : ""}{Number(form.ratePerNight) > 0 ? ` · total ${money(String(nights * Number(form.ratePerNight)))}` : ""}</p>}
          <div className="hotel-row">
            <button type="button" className="pos-primary-button" disabled={busy} onClick={save}>Save booking</button>
            <button type="button" className="pos-secondary-button" onClick={() => setShowForm(false)}>Cancel</button>
          </div>
        </div>
      )}

      {sel && (
        <div className="res-form">
          <div className="hotel-row" style={{ justifyContent: "space-between" }}>
            <h3 style={{ margin: 0 }}>Room {sel.roomName} · {sel.guestName}</h3>
            <button type="button" className="pos-secondary-button" onClick={() => setSel(null)}>Close</button>
          </div>
          <p className="inventory-muted">{longDay(sel.checkIn)} to {longDay(sel.checkOut)} · {sel.nights} night{sel.nights > 1 ? "s" : ""} · {sel.guests} guest{sel.guests > 1 ? "s" : ""}{sel.guestPhone ? ` · ${sel.guestPhone}` : ""} · {STATUS[sel.status] ?? sel.status}</p>
          {Number(sel.ratePerNight) > 0 && <p className="inventory-muted">{money(sel.ratePerNight)} a night · {money(sel.total)} in all{Number(sel.depositExpected) > 0 ? ` · deposit expected ${money(sel.depositExpected)}` : ""}</p>}
          {sel.notes && <p className="inventory-muted">{sel.notes}</p>}
          {sel.status === "booked" && (
            <>
              {sel.checkIn <= today ? (
                <div className="hotel-row">
                  <label className="inventory-field">Room credit limit (KSh, blank = none)<input inputMode="decimal" value={ci.creditLimit} onChange={(e) => setCi({ ...ci, creditLimit: e.target.value })} /></label>
                  <label className="inventory-field">Cash deposit taken (KSh)<input inputMode="decimal" value={ci.deposit} placeholder={Number(sel.depositExpected) > 0 ? sel.depositExpected : ""} onChange={(e) => setCi({ ...ci, deposit: e.target.value })} /></label>
                  <button type="button" className="pos-primary-button" disabled={busy} onClick={() => checkIn(sel)}><LogIn size={15} style={{ verticalAlign: -2, marginRight: 6 }} />Check in</button>
                </div>
              ) : <p className="inventory-muted">Arrives on {longDay(sel.checkIn)}.</p>}
              <div className="hotel-row">
                <button type="button" className="pos-secondary-button" disabled={busy} onClick={() => { if (window.confirm("Cancel this booking?")) act("cancel", "Booking cancelled."); }}>Cancel booking</button>
                {sel.checkIn <= today && <button type="button" className="pos-secondary-button" disabled={busy} onClick={() => { if (window.confirm("Mark this guest as a no-show?")) act("no-show", "Marked as no-show."); }}>No-show</button>}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
