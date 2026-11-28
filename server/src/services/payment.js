import crypto from "crypto";
import { withTransaction } from "../lib/db.js";
import { bookingDeadline, expireLockedBooking } from "./booking-expiry.js";

/**
 * Service pembayaran simulasi.
 */

export class PaymentError extends Error {}

/**
 * Bayar booking. Atomik:
 *   1. Validasi booking milik student + status `menunggu_pembayaran`
 *   2. Payment → `escrow`, catat method + paidAt
 *   3. Booking → `dibayar`
 *   4. Dana masuk escrow mentor (wallet.escrow_balance += amount)
 *   5. Notifikasi: mahasiswa "pembayaran berhasil", mentor "booking baru"
 */
export async function payBooking(studentId, bookingId, method) {
  const result = await withTransaction(async (conn) => {
    // Lock slots before bookings, matching booking creation and expiry.
    const [slotRows] = await conn.query(
      "SELECT slot_id FROM bookings WHERE id = ? AND student_id = ?", [bookingId, studentId]
    );
    if (!slotRows.length) throw new PaymentError("Booking tidak ditemukan.");
    if (slotRows[0].slot_id) {
      await conn.query("SELECT id FROM availability_slots WHERE id = ? FOR UPDATE", [slotRows[0].slot_id]);
    }
    const [rows] = await conn.query(
      `SELECT
        b.id,
        b.mentor_id,
        b.student_id,
        b.status,
        b.slot_id,
        b.expires_at,
        b.created_at,
        b.scheduled_start_at,
        p.status AS payment_status,
        p.id AS payment_id,
        p.amount AS payment_amount,
        p.total AS payment_total,
        s.name AS subject_name,
        um.full_name AS mentor_name,
        us.full_name AS student_name
      FROM bookings b
      LEFT JOIN payments p ON p.booking_id = b.id
      JOIN subjects s ON b.subject_id = s.id
      JOIN users um ON b.mentor_id = um.id
      JOIN users us ON b.student_id = us.id
      WHERE b.id = ? FOR UPDATE`,
      [bookingId]
    );

    const booking = rows[0];
    if (!booking || booking.student_id !== studentId) {
      throw new PaymentError("Booking tidak ditemukan.");
    }
    if (!booking.payment_id) {
      throw new PaymentError("Data pembayaran tidak ditemukan.");
    }
    if (["dibayar", "diterima", "selesai"].includes(booking.status) &&
        ["escrow", "selesai"].includes(booking.payment_status)) return { id: booking.id };
    if (booking.status !== "menunggu_pembayaran") {
      throw new PaymentError("Booking ini sudah diproses atau kedaluwarsa.");
    }
    if (bookingDeadline(booking) <= Date.now()) {
      await expireLockedBooking(conn, booking);
      return { expired: true };
    }
    if (booking.payment_status !== "diproses") throw new PaymentError("Status pembayaran tidak valid.");

    const extRef = `PAY-${crypto.randomUUID()}`;

    await conn.query(
      `UPDATE payments 
       SET status = 'escrow', method = ?, provider = 'simulasi', external_ref = ?, paid_at = NOW()
       WHERE id = ?`,
      [method, extRef, booking.payment_id]
    );

    await conn.query(
      "UPDATE bookings SET status = 'dibayar' WHERE id = ?",
      [bookingId]
    );

    const [walletUpdate] = await conn.query(
      "UPDATE wallets SET escrow_balance = escrow_balance + ? WHERE user_id = ?",
      [booking.payment_amount, booking.mentor_id]
    );
    if (walletUpdate.affectedRows !== 1) {
      throw new PaymentError("Dompet mentor tidak tersedia. Pembayaran dibatalkan.");
    }

    const studentNotifId = crypto.randomUUID();
    const mentorNotifId = crypto.randomUUID();

    await conn.query(
      `INSERT INTO notifications (id, user_id, category, title, body, booking_id) VALUES (?, ?, ?, ?, ?, ?)`,
      [
        studentNotifId,
        studentId,
        "pembayaran",
        "Pembayaran berhasil",
        `Rp${Number(booking.payment_total).toLocaleString("id-ID")} ditahan di escrow untuk kelas ${booking.subject_name} bersama ${booking.mentor_name}.`,
        bookingId,
      ]
    );

    await conn.query(
      `INSERT INTO notifications (id, user_id, category, title, body, booking_id) VALUES (?, ?, ?, ?, ?, ?)`,
      [
        mentorNotifId,
        booking.mentor_id,
        "sesi",
        "Booking baru masuk",
        `${booking.student_name} membooking kelas ${booking.subject_name} dan sudah membayar.`,
        bookingId,
      ]
    );

    return { id: booking.id };
  });
  // Expiry must commit before returning an error to the client.
  if (result.expired) throw new PaymentError("Waktu pembayaran habis. Silakan pilih slot lagi.");
  return result.id;
}
