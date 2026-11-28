import { db, withTransaction } from "../lib/db.js";
import { sqlDate, toUtcDate } from "../lib/datetime.js";

export const BOOKING_HOLD_MS = 30 * 60 * 1000;

export function bookingDeadline(booking) {
  const holdEnd = booking.expires_at
    ? toUtcDate(booking.expires_at).getTime()
    : toUtcDate(booking.created_at).getTime() + BOOKING_HOLD_MS;
  return Math.min(holdEnd, toUtcDate(booking.scheduled_start_at).getTime());
}

// Caller holds the slot lock, then the booking lock (same order as payment).
export async function expireLockedBooking(conn, booking) {
  await conn.query(
    "UPDATE bookings SET status = 'kedaluwarsa', slot_id = NULL WHERE id = ?",
    [booking.id]
  );
  if (booking.slot_id) {
    await conn.query(
      "UPDATE availability_slots SET state = 'open' WHERE id = ? AND state = 'booked'",
      [booking.slot_id]
    );
  }
}

/** Lazy expiry on reads/bookings, plus the server's periodic sweep. */
export async function expirePendingBookings({ slotId, bookingId, mentorId, studentId, now = new Date() } = {}) {
  const params = [sqlDate(now), sqlDate(now)];
  let filter = "";
  if (slotId) { filter += " AND slot_id = ?"; params.push(slotId); }
  if (bookingId) { filter += " AND id = ?"; params.push(bookingId); }
  if (mentorId) { filter += " AND mentor_id = ?"; params.push(mentorId); }
  if (studentId) { filter += " AND student_id = ?"; params.push(studentId); }
  const [candidates] = await db.query(
    `SELECT id, slot_id FROM bookings
     WHERE status = 'menunggu_pembayaran'
       AND (COALESCE(expires_at, DATE_ADD(created_at, INTERVAL 30 MINUTE)) <= ?
         OR scheduled_start_at <= ?)${filter}`, params
  );
  let expired = 0;
  for (const candidate of candidates) {
    await withTransaction(async (conn) => {
      if (candidate.slot_id) {
        await conn.query("SELECT id FROM availability_slots WHERE id = ? FOR UPDATE", [candidate.slot_id]);
      }
      const [rows] = await conn.query("SELECT * FROM bookings WHERE id = ? FOR UPDATE", [candidate.id]);
      const booking = rows[0];
      if (!booking || booking.status !== "menunggu_pembayaran" || bookingDeadline(booking) > now.getTime()) return;
      await expireLockedBooking(conn, booking);
      expired++;
    });
  }
  return expired;
}
