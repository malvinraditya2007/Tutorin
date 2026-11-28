import crypto from "crypto";
import { withTransaction } from "../lib/db.js";
import { computeFees, minutesToDurationEnum } from "../lib/fees.js";
import { sqlDate, toUtcDate } from "../lib/datetime.js";
import { BOOKING_HOLD_MS, expirePendingBookings } from "./booking-expiry.js";

/** Service booking: pembuatan, penerimaan, penolakan. */

export class BookingError extends Error {}

/** Referensi acak agar tidak cepat bertabrakan. */
function makeReference() {
  return `TTR-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
}

/**
 * Buat booking berstatus `menunggu_pembayaran` dan tautkan ke slot.
 */
export async function createBooking(studentId, input) {
  if (input.durationMinutes !== 60 || input.mode !== "online") {
    throw new BookingError("Booking hanya tersedia untuk sesi online 60 menit.");
  }
  await expirePendingBookings({ slotId: input.slotId });
  return withTransaction(async (conn) => {
    // 1. Validasi slot
    const [slotRows] = await conn.query(
      "SELECT id, mentor_id, starts_at, ends_at, state FROM availability_slots WHERE id = ? FOR UPDATE",
      [input.slotId]
    );
    const slot = slotRows[0];
    if (!slot) throw new BookingError("Slot tidak ditemukan.");
    if (slot.mentor_id !== input.mentorId) {
      throw new BookingError("Slot bukan milik mentor ini.");
    }
    if (slot.state !== "open") {
      throw new BookingError("Slot sudah dipesan. Pilih waktu lain.");
    }
    const start = toUtcDate(slot.starts_at).getTime();
    const end = toUtcDate(slot.ends_at).getTime();
    if (!Number.isFinite(start) || start <= Date.now()) {
      throw new BookingError("Slot harus di waktu mendatang.");
    }
    if (end - start !== input.durationMinutes * 60 * 1000) {
      throw new BookingError("Durasi booking tidak sesuai dengan jadwal slot.");
    }

    // 2. Validasi mentor
    const [mentorRows] = await conn.query(
      `SELECT mp.hourly_rate, mp.is_published FROM mentor_profiles mp
       JOIN users u ON u.id = mp.user_id WHERE mp.user_id = ? AND u.deleted_at IS NULL`,
      [input.mentorId]
    );
    const mentor = mentorRows[0];
    if (!mentor || !mentor.is_published) {
      throw new BookingError("Mentor tidak tersedia.");
    }
    const [subjects] = await conn.query(
      "SELECT subject_id FROM mentor_subjects WHERE mentor_id = ? AND subject_id = ?",
      [input.mentorId, input.subjectId]
    );
    if (!subjects.length) throw new BookingError("Mata kuliah tidak diajar mentor ini.");

    const fees = computeFees(mentor.hourly_rate, input.durationMinutes);
    const durationEnum = minutesToDurationEnum(input.durationMinutes).replace(/^m/, "");

    const bookingId = crypto.randomUUID();
    const paymentId = crypto.randomUUID();
    const reference = makeReference();
    const expiresAt = new Date(Math.min(Date.now() + BOOKING_HOLD_MS, start));

    await conn.query(
      `INSERT INTO bookings 
        (id, reference, student_id, mentor_id, subject_id, slot_id, topic, scheduled_start_at, scheduled_end_at, duration_minutes, mode, status, hourly_rate_snapshot, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'menunggu_pembayaran', ?, ?)`,
      [
        bookingId,
        reference,
        studentId,
        input.mentorId,
        input.subjectId,
        input.slotId,
        input.topic || null,
        sqlDate(slot.starts_at),
        sqlDate(slot.ends_at),
        durationEnum,
        input.mode,
        mentor.hourly_rate,
        sqlDate(expiresAt),
      ]
    );

    await conn.query(
      `INSERT INTO payments 
        (id, booking_id, amount, service_fee, total, status)
       VALUES (?, ?, ?, ?, ?, 'diproses')`,
      [paymentId, bookingId, fees.amount, fees.serviceFee, fees.total]
    );

    await conn.query(
      "UPDATE availability_slots SET state = 'booked' WHERE id = ?",
      [input.slotId]
    );

    return {
      id: bookingId,
      reference,
      studentId,
      mentorId: input.mentorId,
      subjectId: input.subjectId,
      slotId: input.slotId,
      topic: input.topic,
      scheduledStartAt: slot.starts_at,
      scheduledEndAt: slot.ends_at,
      durationMinutes: durationEnum,
      mode: input.mode,
      status: "menunggu_pembayaran",
      expiresAt: expiresAt.toISOString(),
      hourlyRateSnapshot: mentor.hourly_rate,
    };
  });
}
