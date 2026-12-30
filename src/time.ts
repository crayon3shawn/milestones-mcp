/**
 * Date math for the single-layer D-Day model.
 *
 * Every item is a date node. Relative to "today" in the item's own time zone:
 *   - future date  -> Countdown, labelled `D-N`
 *   - today        -> `D-Day`
 *   - past date    -> Milestone, labelled `D+N`
 *
 * `day_delta` is the signed CALENDAR-DATE difference `target_date - today`
 * (positive = future, 0 = today, negative = past), computed from local dates,
 * never from `floor(ms / 86400000)`. The interactive card (src/ui.ts) mirrors
 * this exact algorithm; keep the two in sync.
 *
 * - Dates are stored as YYYY-MM-DD with an optional HH:MM (defaults to 00:00).
 * - Instants are interpreted in the item's IANA time zone (default UTC, configurable).
 * - "X years Y months" uses calendar months, clamping month-ends (Jan 31 + 1 month = Feb 28/29).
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

export interface LocalDateTime extends DateParts {
  hour: number;
  minute: number;
  second: number;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
}

/** Parse and validate YYYY-MM-DD (rejects non-existent dates such as 2027-02-30). */
export function parseDate(value: string): DateParts | null {
  const m = DATE_RE.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

/** Parse and validate HH:MM (24-hour clock). */
export function parseTime(value: string): { hour: number; minute: number } | null {
  const m = TIME_RE.exec(value);
  if (!m) return null;
  return { hour: Number(m[1]), minute: Number(m[2]) };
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

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatterCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(tz, f);
  }
  return f;
}

/** Wall-clock time of a UTC instant in the given time zone. */
export function epochToZoned(epochMs: number, tz: string): LocalDateTime {
  const parts = formatterFor(tz).formatToParts(new Date(epochMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") % 24,
    minute: get("minute"),
    second: get("second"),
  };
}

/** Wall-clock time treated as UTC, in ms (only meaningful for differences). */
export function naiveMs(t: LocalDateTime): number {
  const d = new Date(0);
  d.setUTCFullYear(t.year, t.month - 1, t.day);
  d.setUTCHours(t.hour, t.minute, t.second, 0);
  return d.getTime();
}

/** UTC offset of a time zone at an instant, in ms (Brisbane = +36_000_000). */
export function timeZoneOffsetMs(epochMs: number, tz: string): number {
  const floored = Math.floor(epochMs / 1000) * 1000;
  return naiveMs(epochToZoned(floored, tz)) - floored;
}

/** Convert a wall-clock time in a zone to a UTC instant (two-pass DST correction). */
export function zonedToEpoch(t: LocalDateTime, tz: string): number {
  const guess = naiveMs(t);
  const off1 = timeZoneOffsetMs(guess, tz);
  let epoch = guess - off1;
  const off2 = timeZoneOffsetMs(epoch, tz);
  if (off2 !== off1) epoch = guess - off2;
  return epoch;
}

/** Add n calendar months, clamping the day to the end of the month. */
export function addMonthsClamped<T extends DateParts>(start: T, months: number): T {
  const index = start.year * 12 + (start.month - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index - year * 12) + 1;
  const day = Math.min(start.day, daysInMonth(year, month));
  return { ...start, year, month, day };
}

export interface CalendarDiff {
  years: number;
  months: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

/**
 * Calendar difference between two wall-clock times (end >= start).
 * Whole calendar months first (month-end clamped), the remainder as d/h/m/s.
 */
export function calendarDiff(start: LocalDateTime, end: LocalDateTime): CalendarDiff {
  const endMs = naiveMs(end);
  if (endMs < naiveMs(start)) {
    return { years: 0, months: 0, days: 0, hours: 0, minutes: 0, seconds: 0 };
  }
  let total = (end.year - start.year) * 12 + (end.month - start.month);
  let anchor = addMonthsClamped(start, total);
  while (total > 0 && naiveMs(anchor) > endMs) {
    total -= 1;
    anchor = addMonthsClamped(start, total);
  }
  let rest = endMs - naiveMs(anchor);
  const days = Math.floor(rest / DAY_MS);
  rest -= days * DAY_MS;
  const hours = Math.floor(rest / HOUR_MS);
  rest -= hours * HOUR_MS;
  const minutes = Math.floor(rest / MINUTE_MS);
  rest -= minutes * MINUTE_MS;
  return {
    years: Math.floor(total / 12),
    months: total % 12,
    days,
    hours,
    minutes,
    seconds: Math.floor(rest / 1000),
  };
}

export function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** "1 year 6 months · 3 days"; zero years/months are omitted, days are always shown. */
export function formatYearsMonthsDays(d: Pick<CalendarDiff, "years" | "months" | "days">): string {
  const head: string[] = [];
  if (d.years > 0) head.push(plural(d.years, "year"));
  if (d.months > 0) head.push(plural(d.months, "month"));
  const dayPart = plural(d.days, "day");
  return head.length ? `${head.join(" ")} · ${dayPart}` : dayPart;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function weekdayOf(date: DateParts): string {
  const d = new Date(0);
  d.setUTCFullYear(date.year, date.month - 1, date.day);
  return WEEKDAYS[d.getUTCDay()]!;
}

/** "Sun, Aug 8, 2027", plus " 09:30" when a time is set. */
export function formatDate(targetDate: string, targetTime?: string | null): string {
  const p = parseDate(targetDate);
  if (!p) return targetDate;
  const base = `${weekdayOf(p)}, ${MONTHS[p.month - 1]} ${p.day}, ${p.year}`;
  return targetTime ? `${base} ${targetTime}` : base;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Midnight of a calendar date as a naive UTC ms value (for whole-day differences). */
function dateOnlyMs(d: DateParts): number {
  return naiveMs({ year: d.year, month: d.month, day: d.day, hour: 0, minute: 0, second: 0 });
}

/**
 * Signed calendar-date difference `target - today` in days.
 * Positive = future, 0 = same calendar date, negative = past.
 */
export function calendarDayDelta(target: DateParts, today: DateParts): number {
  return Math.round((dateOnlyMs(target) - dateOnlyMs(today)) / DAY_MS);
}

/** `D-78`, `D-Day`, `D+12`. */
export function ddayLabel(dayDelta: number): string {
  if (dayDelta === 0) return "D-Day";
  return dayDelta > 0 ? `D-${dayDelta}` : `D+${-dayDelta}`;
}

export type Phase = "countdown" | "today" | "milestone";

export function phaseOf(dayDelta: number): Phase {
  return dayDelta > 0 ? "countdown" : dayDelta === 0 ? "today" : "milestone";
}

export interface Remaining {
  total_ms: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  /** "14h 38m 11s" */
  hms_text: string;
  /** "14:38:11" */
  clock: string;
}

export interface Elapsed {
  years: number;
  months: number;
  days: number;
  /** Whole calendar days since the target date (equals -day_delta). */
  total_days: number;
  /** "1 year 6 months · 3 days" */
  ymd_text: string;
}

export interface MilestoneStatus {
  /** countdown (future date), today (D-Day) or milestone (past date) */
  phase: Phase;
  /** Signed calendar-date difference target_date - today (item's time zone). */
  day_delta: number;
  /** `D-N`, `D-Day` or `D+N` */
  dday_label: string;
  /** Today's date (YYYY-MM-DD) in the item's time zone, used for day_delta. */
  today: string;
  target_epoch_ms: number;
  target_iso: string;
  /** Formatted date, e.g. "Sun, Aug 8, 2027" */
  date_text: string;
  /** Time left until the target instant (countdown only). */
  remaining: Remaining | null;
  /** Calendar time since the target date (milestone only). */
  elapsed: Elapsed | null;
  /** One-line summary, e.g. "D-78 · 78 days to go" or "D+12 · 12 days ago" */
  summary: string;
  /** "none" or "yearly" (birthdays, anniversaries) */
  repeat: Repeat;
  /** Date (YYYY-MM-DD) the status above counts to: target_date, or the next yearly occurrence. */
  occurrence_date: string;
  /** Yearly only: which anniversary occurrence_date is (0 = the original date itself). */
  anniversary: number | null;
  /** Yearly only, once the original date has passed: calendar time since the original date. */
  since: Elapsed | null;
  /** Yearly only: start of the current cycle (previous occurrence, or null before the first anniversary). */
  cycle_start_epoch_ms: number | null;
}

export type Repeat = "none" | "yearly";
export const REPEATS: readonly Repeat[] = ["none", "yearly"];

/** 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st ... */
export function ordinal(n: number): string {
  const m100 = n % 100;
  if (m100 >= 11 && m100 <= 13) return n + "th";
  return n + (["th", "st", "nd", "rd"][n % 10] ?? "th");
}

function isoDate(d: DateParts): string {
  return d.year + "-" + pad2(d.month) + "-" + pad2(d.day);
}

/** The month/day of `original` in `year`; Feb 29 falls on Feb 28 in common years. */
export function occurrenceIn(original: DateParts, year: number): DateParts {
  return { year, month: original.month, day: Math.min(original.day, daysInMonth(year, original.month)) };
}

export function splitDuration(totalMs: number): Remaining {
  const ms = Math.max(0, totalMs);
  const days = Math.floor(ms / DAY_MS);
  let rest = ms - days * DAY_MS;
  const hours = Math.floor(rest / HOUR_MS);
  rest -= hours * HOUR_MS;
  const minutes = Math.floor(rest / MINUTE_MS);
  rest -= minutes * MINUTE_MS;
  const seconds = Math.floor(rest / 1000);
  return {
    total_ms: ms,
    days,
    hours,
    minutes,
    seconds,
    hms_text: `${pad2(hours)}h ${pad2(minutes)}m ${pad2(seconds)}s`,
    clock: `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`,
  };
}

/** UTC instant of the target date/time in its time zone. */
export function targetEpoch(targetDate: string, targetTime: string | null | undefined, tz: string): number {
  const d = parseDate(targetDate);
  if (!d) throw new ValidationError(`Invalid date: ${targetDate} (expected YYYY-MM-DD)`);
  const t = targetTime ? parseTime(targetTime) : { hour: 0, minute: 0 };
  if (!t) throw new ValidationError(`Invalid time: ${targetTime} (expected HH:MM)`);
  return zonedToEpoch({ ...d, hour: t.hour, minute: t.minute, second: 0 }, tz);
}

export interface StatusInput {
  target_date: string;
  target_time?: string | null;
  timezone?: string | null;
  repeat?: string | null;
}

export function computeStatus(item: StatusInput, nowMs: number): MilestoneStatus {
  const tz = item.timezone && isValidTimeZone(item.timezone) ? item.timezone : DEFAULT_TIMEZONE;
  const original = parseDate(item.target_date);
  if (!original) throw new ValidationError(`Invalid date: ${item.target_date} (expected YYYY-MM-DD)`);
  const nowLocal = epochToZoned(nowMs, tz);
  const repeat: Repeat = item.repeat === "yearly" ? "yearly" : "none";

  // Yearly items count to the next occurrence once the original date has passed
  let targetDate: DateParts = original;
  let anniversary: number | null = null;
  let since: Elapsed | null = null;
  let cycle_start_epoch_ms: number | null = null;
  if (repeat === "yearly") {
    anniversary = 0;
    if (calendarDayDelta(original, nowLocal) < 0) {
      let occ = occurrenceIn(original, nowLocal.year);
      if (calendarDayDelta(occ, nowLocal) < 0) occ = occurrenceIn(original, nowLocal.year + 1);
      targetDate = occ;
      anniversary = occ.year - original.year;
      const zero0 = { hour: 0, minute: 0, second: 0 };
      const d = calendarDiff({ ...original, ...zero0 }, { year: nowLocal.year, month: nowLocal.month, day: nowLocal.day, ...zero0 });
      since = { years: d.years, months: d.months, days: d.days, total_days: -calendarDayDelta(original, nowLocal), ymd_text: formatYearsMonthsDays(d) };
      const prev = anniversary > 1 ? occurrenceIn(original, occ.year - 1) : original;
      cycle_start_epoch_ms = targetEpoch(isoDate(prev), item.target_time, tz);
    }
  }
  const occurrence_date = isoDate(targetDate);
  const target = targetEpoch(occurrence_date, item.target_time, tz);
  const day_delta = calendarDayDelta(targetDate, nowLocal);
  const phase = phaseOf(day_delta);
  const dday_label = ddayLabel(day_delta);
  const date_text = formatDate(occurrence_date, item.target_time);
  const tail = anniversary ? " · " + ordinal(anniversary) + " anniversary" : "";
  const extra = { repeat, occurrence_date, anniversary, since, cycle_start_epoch_ms };
  const base = {
    phase,
    day_delta,
    dday_label,
    today: `${nowLocal.year}-${pad2(nowLocal.month)}-${pad2(nowLocal.day)}`,
    target_epoch_ms: target,
    target_iso: new Date(target).toISOString(),
    date_text,
  };

  if (phase === "countdown") {
    const remaining = splitDuration(target - nowMs);
    return { ...base, remaining, elapsed: null, summary: `${dday_label} · ${plural(day_delta, "day")} to go${tail}`, ...extra };
  }
  if (phase === "today") {
    return { ...base, remaining: null, elapsed: null, summary: `${dday_label} · today${tail}`, ...extra };
  }
  const zero = { hour: 0, minute: 0, second: 0 };
  const diff = calendarDiff({ ...targetDate, ...zero }, { year: nowLocal.year, month: nowLocal.month, day: nowLocal.day, ...zero });
  const ymd_text = formatYearsMonthsDays(diff);
  const elapsed: Elapsed = { years: diff.years, months: diff.months, days: diff.days, total_days: -day_delta, ymd_text };
  return { ...base, remaining: null, elapsed, summary: `${dday_label} · ${ymd_text} ago`, ...extra };
}
