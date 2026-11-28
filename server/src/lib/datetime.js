/** MySQL DATETIME values are stored as UTC; retain that offset in API JSON. */
export function toUtcDate(value) {
  if (value instanceof Date) return value;
  const text = String(value);
  return new Date(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(text)
    ? `${text.replace(" ", "T")}Z` : text);
}

export function sqlDate(value) {
  return toUtcDate(value).toISOString().slice(0, 19).replace("T", " ");
}

export function utcJsonReplacer(key, value) {
  const isTimestamp = /(?:At|_at)$/.test(key) || key === "date";
  return isTimestamp && typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)
    ? `${value.replace(" ", "T")}Z` : value;
}
