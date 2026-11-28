/**
 * Util format tanggal & waktu terpusat (locale id-ID).
 *
 * Menerima `Date` maupun ISO string agar bisa dipakai di Server Component
 * (umumnya `Date`) maupun Client Component (umumnya ISO string hasil
 * serialisasi server→client).
 */
const TIME_ZONE = "Asia/Jakarta";
export function toDate(input) {
    if (input instanceof Date) return input;
    const text = String(input);
    return new Date(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(text)
        ? `${text.replace(" ", "T")}Z` : text);
}
/** Format tanggal dengan opsi Intl bebas (default id-ID). */
export function formatDate(input, options) {
    return toDate(input).toLocaleDateString("id-ID", { ...options, timeZone: TIME_ZONE });
}
/** Format jam:menit, mis. "19.00". */
export function formatTime(input) {
    return toDate(input).toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: TIME_ZONE,
    });
}
/** Format ringkas untuk timestamp notifikasi, mis. "07 Okt, 14.48". */
export function formatNotifTime(input) {
    return toDate(input).toLocaleString("id-ID", {
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: TIME_ZONE,
    });
}

/** datetime-local values always represent WIB, regardless of the device zone. */
export function fromWibInput(value) {
    return new Date(`${value}+07:00`);
}

export function toWibInput(input) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
        timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(toDate(input)).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
