/**
 * 日期與時間計算：倒數（countdown）、正數累計（countup）、自動（auto）。
 *
 * - 日期以 YYYY-MM-DD 儲存，可選 HH:MM；未指定時間視為當天 00:00。
 * - 時間點一律在指定的 IANA 時區解讀（預設 Australia/Brisbane，UTC+10，無日光節約）。
 * - 「X 年 Y 個月」採日曆月計算，月底會夾到該月最後一天（例如 1/31 + 1 個月 = 2/28 或 2/29）。
 */

export const DEFAULT_TIMEZONE = "Australia/Brisbane";

export type Mode = "countdown" | "countup" | "auto";
export const MODES: readonly Mode[] = ["countdown", "countup", "auto"];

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

/** 解析並驗證 YYYY-MM-DD（會擋下 2027-02-30 這類不存在的日期）。 */
export function parseDate(value: string): DateParts | null {
  const m = DATE_RE.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

/** 解析並驗證 HH:MM（24 小時制）。 */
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

/** 某個 UTC 時間點在指定時區的牆上時間。 */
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

/** 把牆上時間當成 UTC 換算成毫秒（只用來做差值，不代表真實時間點）。 */
export function naiveMs(t: LocalDateTime): number {
  const d = new Date(0);
  d.setUTCFullYear(t.year, t.month - 1, t.day);
  d.setUTCHours(t.hour, t.minute, t.second, 0);
  return d.getTime();
}

/** 指定時區在某個時間點相對 UTC 的位移（毫秒），例如 Brisbane 為 +36_000_000。 */
export function timeZoneOffsetMs(epochMs: number, tz: string): number {
  const floored = Math.floor(epochMs / 1000) * 1000;
  return naiveMs(epochToZoned(floored, tz)) - floored;
}

/** 指定時區的牆上時間換算成 UTC 時間點（處理日光節約的兩段式修正）。 */
export function zonedToEpoch(t: LocalDateTime, tz: string): number {
  const guess = naiveMs(t);
  const off1 = timeZoneOffsetMs(guess, tz);
  let epoch = guess - off1;
  const off2 = timeZoneOffsetMs(epoch, tz);
  if (off2 !== off1) epoch = guess - off2;
  return epoch;
}

/** 加上 n 個日曆月，日期超出該月天數時夾到月底。 */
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
 * 兩個牆上時間之間的日曆差（end >= start）。
 * 先算完整的日曆月數（月底夾到月末），剩下的再換算成天、時、分、秒。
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

/** 「1 年 6 個月 · 3 天」；為 0 的年／月省略，天數一定顯示。 */
export function formatYearsMonthsDays(d: Pick<CalendarDiff, "years" | "months" | "days">): string {
  const head: string[] = [];
  if (d.years > 0) head.push(`${d.years} 年`);
  if (d.months > 0) head.push(`${d.months} 個月`);
  const dayPart = `${d.days} 天`;
  return head.length ? `${head.join(" ")} · ${dayPart}` : dayPart;
}

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

export function weekdayOf(date: DateParts): string {
  const d = new Date(0);
  d.setUTCFullYear(date.year, date.month - 1, date.day);
  return WEEKDAYS[d.getUTCDay()]!;
}

/** 「2027 年 8 月 8 日（週日）」，有時間時加上「 09:30」。 */
export function formatDateZh(targetDate: string, targetTime?: string | null): string {
  const p = parseDate(targetDate);
  if (!p) return targetDate;
  const base = `${p.year} 年 ${p.month} 月 ${p.day} 日（週${weekdayOf(p)}）`;
  return targetTime ? `${base} ${targetTime}` : base;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export interface Remaining {
  total_ms: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  /** 「14 小時 38 分 11 秒」 */
  hms_text: string;
  /** 「14:38:11」 */
  clock: string;
}

export interface Elapsed extends CalendarDiff {
  total_ms: number;
  total_days: number;
  /** 「1 年 6 個月 · 3 天」 */
  ymd_text: string;
}

export interface MilestoneStatus {
  /** 實際顯示的模式（auto 會依日期轉成 countdown 或 countup） */
  effective_mode: "countdown" | "countup";
  /** countdown 模式且已過目標時間 */
  expired: boolean;
  target_epoch_ms: number;
  target_iso: string;
  /** 已格式化的日期，例如「2027 年 8 月 8 日（週日）」 */
  date_text: string;
  remaining: Remaining | null;
  elapsed: Elapsed | null;
  /** 一行摘要，例如「還有 590 天 14 小時 38 分 11 秒」或「已過 1 年 6 個月 · 3 天」 */
  summary: string;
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
    hms_text: `${pad2(hours)} 小時 ${pad2(minutes)} 分 ${pad2(seconds)} 秒`,
    clock: `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`,
  };
}

/** 目標日期時間（在其時區）對應的 UTC 時間點。 */
export function targetEpoch(targetDate: string, targetTime: string | null | undefined, tz: string): number {
  const d = parseDate(targetDate);
  if (!d) throw new Error(`日期格式錯誤：${targetDate}（需要 YYYY-MM-DD）`);
  const t = targetTime ? parseTime(targetTime) : { hour: 0, minute: 0 };
  if (!t) throw new Error(`時間格式錯誤：${targetTime}（需要 HH:MM）`);
  return zonedToEpoch({ ...d, hour: t.hour, minute: t.minute, second: 0 }, tz);
}

export interface StatusInput {
  target_date: string;
  target_time?: string | null;
  mode: Mode;
  timezone?: string | null;
}

export function computeStatus(item: StatusInput, nowMs: number): MilestoneStatus {
  const tz = item.timezone && isValidTimeZone(item.timezone) ? item.timezone : DEFAULT_TIMEZONE;
  const target = targetEpoch(item.target_date, item.target_time, tz);
  const isFuture = target > nowMs;
  const effective: "countdown" | "countup" =
    item.mode === "countdown" ? "countdown" : item.mode === "countup" ? "countup" : isFuture ? "countdown" : "countup";
  const date_text = formatDateZh(item.target_date, item.target_time);
  const base = { target_epoch_ms: target, target_iso: new Date(target).toISOString(), date_text };

  if (effective === "countdown") {
    const remaining = splitDuration(target - nowMs);
    const expired = !isFuture;
    let summary: string;
    if (expired) {
      const ago = Math.floor((nowMs - target) / DAY_MS);
      summary = ago > 0 ? `已到期（${ago} 天前）` : "已到期（今天）";
    } else {
      summary = `還有 ${remaining.days} 天 ${remaining.hms_text}`;
    }
    return { ...base, effective_mode: "countdown", expired, remaining, elapsed: null, summary };
  }

  // countup：目標在未來時，已過時間為 0
  const elapsedMs = Math.max(0, nowMs - target);
  const startLocal = epochToZoned(target, tz);
  const nowLocal = epochToZoned(Math.max(nowMs, target), tz);
  const diff = calendarDiff(startLocal, nowLocal);
  const ymd_text = formatYearsMonthsDays(diff);
  const elapsed: Elapsed = {
    ...diff,
    total_ms: elapsedMs,
    total_days: Math.floor(elapsedMs / DAY_MS),
    ymd_text,
  };
  const summary = isFuture ? `尚未開始（${date_text}）` : `已過 ${ymd_text}`;
  return { ...base, effective_mode: "countup", expired: false, remaining: null, elapsed, summary };
}
