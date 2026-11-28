import crypto from "crypto";
import { db, withTransaction } from "../lib/db.js";
import { sqlDate } from "../lib/datetime.js";
import { expirePendingBookings } from "./booking-expiry.js";

/** Service ketersediaan slot mentor. */

export class SlotError extends Error {}

/** Slot mentor dalam rentang waktu tertentu. */
export async function listSlots(mentorId, from, to) {
  await expirePendingBookings({ mentorId });
  const [rows] = await db.query(
    `SELECT id, mentor_id AS mentorId, starts_at AS startsAt, ends_at AS endsAt, state, created_at AS createdAt, updated_at AS updatedAt
     FROM availability_slots
     WHERE mentor_id = ? AND starts_at >= ? AND starts_at < ?
     ORDER BY starts_at ASC`,
    [mentorId, sqlDate(from), sqlDate(to)]
  );
  return rows;
}

/**
 * Tambah slot baru (durasi default 60 menit). Menolak bila:
 *   - waktu di masa lalu
 *   - bentrok dengan slot lain
 */
export async function addSlot(mentorId, startsAt) {
  const startDate = startsAt instanceof Date ? startsAt : new Date(startsAt);
  if (!Number.isFinite(startDate.getTime()) || startDate.getTime() <= Date.now()) {
    throw new SlotError("Slot harus di waktu mendatang.");
  }
  const endDate = new Date(startDate.getTime() + 60 * 60 * 1000);

  const startStr = sqlDate(startDate);
  const endStr = sqlDate(endDate);

  return withTransaction(async (conn) => {
    // Serialize slot creation per mentor so concurrent requests cannot overlap.
    await conn.query("SELECT user_id FROM mentor_profiles WHERE user_id = ? FOR UPDATE", [mentorId]);
    // Validasi overlap jadwal slot
    const [overlap] = await conn.query(
      `SELECT id FROM availability_slots
       WHERE mentor_id = ?
         AND state != 'closed'
         AND starts_at < ? AND ends_at > ? FOR UPDATE`,
      [mentorId, endStr, startStr]
    );

    if (overlap.length > 0) {
      throw new SlotError("Sudah ada slot pada waktu itu.");
    }

    const slotId = crypto.randomUUID();
    await conn.query(
      `INSERT INTO availability_slots (id, mentor_id, starts_at, ends_at, state)
       VALUES (?, ?, ?, ?, 'open')`,
      [slotId, mentorId, startStr, endStr]
    );

    return {
      id: slotId,
      mentorId,
      startsAt: startStr,
      endsAt: endStr,
      state: "open",
    };
  });
}

/** Hapus slot. Hanya slot `open` yang boleh dihapus; slot `booked` terkunci. */
export async function removeSlot(mentorId, slotId) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query(
      "SELECT id, mentor_id, state FROM availability_slots WHERE id = ? FOR UPDATE",
      [slotId]
    );
    const slot = rows[0];
    if (!slot || slot.mentor_id !== mentorId) {
      throw new SlotError("Slot tidak ditemukan.");
    }
    if (slot.state === "booked") {
      throw new SlotError("Slot yang sudah dipesan tidak bisa dihapus.");
    }
    await conn.query("DELETE FROM availability_slots WHERE id = ?", [slotId]);
  });
}
