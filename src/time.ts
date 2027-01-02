/**
 * Date math for Day Counts (terms: CONTEXT.md).
 *
 * Every item is one calendar date. Relative to "today" in the item's own time zone:
 *   - before the date -> countdown, the number is the days left (the day before is 1)
 *   - on the date     -> today, the number is 0
 *   - after the date  -> day_n, the date itself is Day 1, so the day after is Day 2
 *
 * Days are calendar-date differences, never floor(ms / 86400000), so the number
 * changes exactly at local midnight and DST days count as one day.
 * The pages recompute this in the browser (src/ui-shared.ts); keep the two in sync.
 */

export const DEFAULT_TIMEZONE = "UTC";

/** Bad user input; safe to show to the caller verbatim. */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export interface DateParts {
  year: number;
  month: number; // 1-12
  day: number;
}

const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar date as UTC midnight (only meaningful for differences and weekdays). */
function dateMs(d: DateParts): number {
  const t = new Date(0);
  t.setUTCFullYear(d.year, d.month - 1, d.day);
  return t.getTime();
}

/** Parse and validate YYYY-MM-DD (rejects non-existent dates such as 2027-02-30). */
export function parseDate(value: string): DateParts | null {
  const m = DATE_RE.exec(value);
  if (!m) return null;
  const d = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  if (d.year < 1) return null;
  const t = new Date(dateMs(d));
  return t.getUTCMonth() === d.month - 1 && t.getUTCDate() === d.day ? d : null;
}

export function isValidTimeZone(tz: string): boolean {
  if (!tz || typeof tz !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

/** Calendar date of an instant in a time zone. */
export function dateIn(epochMs: number, tz: string): DateParts {
  let f = formatterCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    formatterCache.set(tz, f);
  }
  const parts = f.formatToParts(new Date(epochMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

/** Signed calendar-date difference `date - today`: positive = future, negative = past. */
export function dayDelta(date: DateParts, today: DateParts): number {
  return Math.round((dateMs(date) - dateMs(today)) / DAY_MS);
}

export type Phase = "countdown" | "today" | "day_n";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Sun, Aug 8, 2027" */
export function formatDate(d: DateParts): string {
  return `${WEEKDAYS[new Date(dateMs(d)).getUTCDay()]}, ${MONTHS[d.month - 1]} ${d.day}, ${d.year}`;
}

export interface DayCountStatus {
  phase: Phase;
  /** Days left (countdown), 0 (today) or N of "Day N" (day_n) */
  count: number;
  /** "35 days left", "Today" or "Day 551" */
  label: string;
  /** Today's date (YYYY-MM-DD) in the item's time zone */
  today: string;
  /** Formatted date, e.g. "Sun, Aug 8, 2027" */
  date_text: string;
}

export interface StatusInput {
  date: string;
  timezone?: string | null;
}

export function computeStatus(item: StatusInput, nowMs: number): DayCountStatus {
  const date = parseDate(item.date);
  if (!date) throw new ValidationError(`Invalid date: ${item.date} (expected YYYY-MM-DD)`);
  const tz = item.timezone && isValidTimeZone(item.timezone) ? item.timezone : DEFAULT_TIMEZONE;
  const now = dateIn(nowMs, tz);
  const delta = dayDelta(date, now);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  const base = { today: `${pad(now.year, 4)}-${pad(now.month)}-${pad(now.day)}`, date_text: formatDate(date) };
  if (delta > 0) return { phase: "countdown", count: delta, label: `${delta} day${delta === 1 ? "" : "s"} left`, ...base };
  if (delta === 0) return { phase: "today", count: 0, label: "Today", ...base };
  return { phase: "day_n", count: 1 - delta, label: `Day ${1 - delta}`, ...base };
}
