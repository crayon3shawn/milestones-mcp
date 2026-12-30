import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  addMonthsClamped,
  calendarDiff,
  computeStatus,
  daysInMonth,
  calendarDayDelta,
  ddayLabel,
  epochToZoned,
  formatDate,
  formatYearsMonthsDays,
  isValidTimeZone,
  parseDate,
  parseTime,
  phaseOf,
  targetEpoch,
  timeZoneOffsetMs,
  zonedToEpoch,
  type LocalDateTime,
} from "../src/time.ts";

const BNE = "Australia/Brisbane";
const ldt = (s: string): LocalDateTime => {
  const [d, t = "00:00:00"] = s.split(" ");
  const [year, month, day] = d!.split("-").map(Number) as [number, number, number];
  const [hour, minute, second = 0] = t.split(":").map(Number) as [number, number, number?];
  return { year, month, day, hour, minute, second: second ?? 0 };
};

describe("parsing & validation", () => {
  test("parseDate only accepts real dates", () => {
    assert.deepEqual(parseDate("2027-08-08"), { year: 2027, month: 8, day: 8 });
    assert.deepEqual(parseDate("2024-02-29"), { year: 2024, month: 2, day: 29 });
    assert.equal(parseDate("2023-02-29"), null);
    assert.equal(parseDate("2027-02-30"), null);
    assert.equal(parseDate("2027-13-01"), null);
    assert.equal(parseDate("2027-8-8"), null);
    assert.equal(parseDate("hello"), null);
  });

  test("parseTime only accepts 24-hour HH:MM", () => {
    assert.deepEqual(parseTime("09:30"), { hour: 9, minute: 30 });
    assert.deepEqual(parseTime("23:59"), { hour: 23, minute: 59 });
    assert.equal(parseTime("24:00"), null);
    assert.equal(parseTime("9:30"), null);
    assert.equal(parseTime("09:60"), null);
  });

  test("time zone validation", () => {
    assert.equal(isValidTimeZone("Australia/Brisbane"), true);
    assert.equal(isValidTimeZone("Asia/Taipei"), true);
    assert.equal(isValidTimeZone("Mars/Olympus"), false);
    assert.equal(isValidTimeZone(""), false);
  });

  test("leap years and days per month", () => {
    assert.equal(daysInMonth(2024, 2), 29);
    assert.equal(daysInMonth(2023, 2), 28);
    assert.equal(daysInMonth(1900, 2), 28);
    assert.equal(daysInMonth(2000, 2), 29);
    assert.equal(daysInMonth(2027, 4), 30);
  });
});

describe("Australia/Brisbane (UTC+10, no DST)", () => {
  test("offset is +10h all year", () => {
    assert.equal(timeZoneOffsetMs(Date.UTC(2026, 0, 15), BNE), 10 * 3600_000);
    assert.equal(timeZoneOffsetMs(Date.UTC(2026, 6, 15), BNE), 10 * 3600_000);
  });

  test("local 00:00 is 14:00 UTC the previous day", () => {
    assert.equal(targetEpoch("2027-08-08", null, BNE), Date.UTC(2027, 7, 7, 14, 0, 0));
    assert.equal(targetEpoch("2027-08-08", "09:30", BNE), Date.UTC(2027, 7, 7, 23, 30, 0));
  });

  test("local date is already the next day while UTC is not", () => {
    assert.deepEqual(epochToZoned(Date.UTC(2026, 11, 24, 15, 0, 0), BNE), ldt("2026-12-25 01:00:00"));
  });

  test("DST zones convert correctly (Australia/Sydney)", () => {
    // January is AEDT (+11), July is AEST (+10)
    assert.equal(zonedToEpoch(ldt("2026-01-10 00:00"), "Australia/Sydney"), Date.UTC(2026, 0, 9, 13));
    assert.equal(zonedToEpoch(ldt("2026-07-10 00:00"), "Australia/Sydney"), Date.UTC(2026, 6, 9, 14));
  });
});

describe("calendar month math", () => {
  test("month-end clamps to the last day", () => {
    assert.deepEqual(addMonthsClamped({ year: 2023, month: 1, day: 31 }, 1), { year: 2023, month: 2, day: 28 });
    assert.deepEqual(addMonthsClamped({ year: 2024, month: 1, day: 31 }, 1), { year: 2024, month: 2, day: 29 });
    assert.deepEqual(addMonthsClamped({ year: 2024, month: 3, day: 31 }, 1), { year: 2024, month: 4, day: 30 });
    assert.deepEqual(addMonthsClamped({ year: 2024, month: 11, day: 30 }, 3), { year: 2025, month: 2, day: 28 });
    assert.deepEqual(addMonthsClamped({ year: 2024, month: 2, day: 29 }, 12), { year: 2025, month: 2, day: 28 });
  });

  test("Jan 31 to Feb 28 (non-leap) is exactly 1 month", () => {
    assert.deepEqual(calendarDiff(ldt("2023-01-31"), ldt("2023-02-28")), {
      years: 0, months: 1, days: 0, hours: 0, minutes: 0, seconds: 0,
    });
  });

  test("leap year: Jan 31 to Feb 28 is 28 days, to Feb 29 is 1 month", () => {
    assert.equal(calendarDiff(ldt("2024-01-31"), ldt("2024-02-28")).days, 28);
    assert.equal(calendarDiff(ldt("2024-01-31"), ldt("2024-02-28")).months, 0);
    assert.deepEqual(
      { ...calendarDiff(ldt("2024-01-31"), ldt("2024-02-29")) },
      { years: 0, months: 1, days: 0, hours: 0, minutes: 0, seconds: 0 },
    );
  });

  test("Feb 29 to next Feb 28 is 1 year", () => {
    const d = calendarDiff(ldt("2024-02-29"), ldt("2025-02-28"));
    assert.equal(d.years, 1);
    assert.equal(d.months, 0);
    assert.equal(d.days, 0);
  });

  test("a year and a half", () => {
    const d = calendarDiff(ldt("2025-06-24"), ldt("2026-12-27 15:20:05"));
    assert.deepEqual(d, { years: 1, months: 6, days: 3, hours: 15, minutes: 20, seconds: 5 });
  });

  test("under a month is expressed in days", () => {
    const d = calendarDiff(ldt("2026-12-20 10:00"), ldt("2027-01-19 09:00"));
    assert.equal(d.months, 0);
    assert.equal(d.days, 29);
    assert.equal(d.hours, 23);
  });

  test("end before start returns zeros", () => {
    assert.deepEqual(calendarDiff(ldt("2027-01-01"), ldt("2026-01-01")), {
      years: 0, months: 0, days: 0, hours: 0, minutes: 0, seconds: 0,
    });
  });

  test("\"X years Y months · Z days\" format", () => {
    assert.equal(formatYearsMonthsDays({ years: 1, months: 6, days: 3 }), "1 year 6 months · 3 days");
    assert.equal(formatYearsMonthsDays({ years: 0, months: 6, days: 3 }), "6 months · 3 days");
    assert.equal(formatYearsMonthsDays({ years: 2, months: 0, days: 0 }), "2 years · 0 days");
    assert.equal(formatYearsMonthsDays({ years: 0, months: 0, days: 12 }), "12 days");
    assert.equal(formatYearsMonthsDays({ years: 0, months: 0, days: 0 }), "0 days");
  });

  test("1 day / 1 month / 1 year are singular", () => {
    assert.equal(formatYearsMonthsDays({ years: 1, months: 1, days: 1 }), "1 year 1 month · 1 day");
  });

  test("date with weekday", () => {
    assert.equal(formatDate("2027-08-08"), "Sun, Aug 8, 2027");
    assert.equal(formatDate("2024-02-29", "09:30"), "Thu, Feb 29, 2024 09:30");
  });
});

describe("D-Day helpers", () => {
  test("calendarDayDelta is target - today in whole calendar days", () => {
    assert.equal(calendarDayDelta({ year: 2026, month: 12, day: 31 }, { year: 2026, month: 12, day: 25 }), 6);
    assert.equal(calendarDayDelta({ year: 2026, month: 12, day: 25 }, { year: 2026, month: 12, day: 25 }), 0);
    assert.equal(calendarDayDelta({ year: 2026, month: 12, day: 20 }, { year: 2026, month: 12, day: 25 }), -5);
    // across a leap day and a year boundary
    assert.equal(calendarDayDelta({ year: 2028, month: 3, day: 1 }, { year: 2028, month: 2, day: 28 }), 2);
    assert.equal(calendarDayDelta({ year: 2027, month: 1, day: 1 }, { year: 2026, month: 12, day: 31 }), 1);
  });

  test("ddayLabel / phaseOf", () => {
    assert.equal(ddayLabel(78), "D-78");
    assert.equal(ddayLabel(0), "D-Day");
    assert.equal(ddayLabel(-12), "D+12");
    assert.equal(phaseOf(1), "countdown");
    assert.equal(phaseOf(0), "today");
    assert.equal(phaseOf(-1), "milestone");
  });
});

describe("computeStatus (D-Day model)", () => {
  // Brisbane 2026-12-25 09:21:49 (UTC 2026-12-24 23:21:49)
  const now = Date.UTC(2026, 11, 24, 23, 21, 49);

  test("future date is a countdown (D-N) with a live remaining clock", () => {
    const s = computeStatus({ target_date: "2026-12-31", timezone: BNE }, now);
    assert.equal(s.phase, "countdown");
    assert.equal(s.day_delta, 6);
    assert.equal(s.dday_label, "D-6");
    assert.equal(s.today, "2026-12-25");
    // instant difference is 5d 14:38:11, but the calendar-date difference is 6
    assert.equal(s.remaining!.days, 5);
    assert.equal(s.remaining!.hms_text, "14h 38m 11s");
    assert.equal(s.remaining!.clock, "14:38:11");
    assert.equal(s.summary, "D-6 · 6 days to go");
    assert.equal(s.elapsed, null);
  });

  test("uses calendar dates, not floor(ms / 86400000)", () => {
    // tomorrow 00:00 is only ~14.6h away: floor() would say 0, the calendar says D-1
    const s = computeStatus({ target_date: "2026-12-26", timezone: BNE }, now);
    assert.equal(s.remaining!.days, 0);
    assert.equal(s.day_delta, 1);
    assert.equal(s.dday_label, "D-1");
    assert.equal(s.summary, "D-1 · 1 day to go");
  });

  test("today is D-Day regardless of the time of day", () => {
    for (const target_time of [null, "00:00", "23:59"]) {
      const s = computeStatus({ target_date: "2026-12-25", target_time, timezone: BNE }, now);
      assert.equal(s.phase, "today");
      assert.equal(s.day_delta, 0);
      assert.equal(s.dday_label, "D-Day");
      assert.equal(s.summary, "D-Day · today");
      assert.equal(s.remaining, null);
      assert.equal(s.elapsed, null);
    }
  });

  test("past date automatically becomes a milestone (D+N)", () => {
    const s = computeStatus({ target_date: "2026-12-20", timezone: BNE }, now);
    assert.equal(s.phase, "milestone");
    assert.equal(s.day_delta, -5);
    assert.equal(s.dday_label, "D+5");
    assert.equal(s.elapsed!.total_days, 5);
    assert.equal(s.summary, "D+5 · 5 days ago");
  });

  test("milestone elapsed uses calendar months", () => {
    const s = computeStatus({ target_date: "2025-06-22", timezone: BNE }, now);
    assert.equal(s.dday_label, "D+551");
    assert.equal(s.elapsed!.years, 1);
    assert.equal(s.elapsed!.months, 6);
    assert.equal(s.elapsed!.days, 3);
    assert.equal(s.elapsed!.ymd_text, "1 year 6 months · 3 days");
    assert.equal(s.summary, "D+551 · 1 year 6 months · 3 days ago");
  });

  test("day boundary follows the item's time zone, not UTC", () => {
    // UTC is still 12/24, Brisbane is already 12/25
    assert.equal(computeStatus({ target_date: "2026-12-24", timezone: BNE }, now).dday_label, "D+1");
    assert.equal(computeStatus({ target_date: "2026-12-25", timezone: BNE }, now).dday_label, "D-Day");
    // Los Angeles is still 12/24 15:21
    assert.equal(computeStatus({ target_date: "2026-12-25", timezone: "America/Los_Angeles" }, now).dday_label, "D-1");
    assert.equal(computeStatus({ target_date: "2026-12-24", timezone: "America/Los_Angeles" }, now).dday_label, "D-Day");
  });

  test("label flips exactly at local midnight", () => {
    const item = { target_date: "2026-12-26", timezone: BNE };
    const midnight = targetEpoch("2026-12-26", null, BNE);
    assert.equal(computeStatus(item, midnight - 1000).dday_label, "D-1");
    assert.equal(computeStatus(item, midnight).dday_label, "D-Day");
    assert.equal(computeStatus(item, midnight + 86_400_000).dday_label, "D+1");
  });

  test("DST transitions do not skew the day count (Australia/Sydney)", () => {
    // DST starts 2026-10-04 in Sydney (the day is 23 hours long)
    const sydNow = zonedToEpoch(ldt("2026-10-03 12:00"), "Australia/Sydney");
    assert.equal(computeStatus({ target_date: "2026-10-05", timezone: "Australia/Sydney" }, sydNow).day_delta, 2);
    assert.equal(computeStatus({ target_date: "2026-10-01", timezone: "Australia/Sydney" }, sydNow).day_delta, -2);
  });

  test("invalid time zone falls back to UTC (DEFAULT_TIMEZONE)", () => {
    const s = computeStatus({ target_date: "2027-08-08", timezone: "Bad/Zone" }, now);
    assert.equal(s.target_epoch_ms, Date.UTC(2027, 7, 8));
  });

  test("other time zones (Asia/Taipei UTC+8)", () => {
    const s = computeStatus({ target_date: "2027-08-08", timezone: "Asia/Taipei" }, now);
    assert.equal(s.target_epoch_ms, Date.UTC(2027, 7, 7, 16));
    assert.equal(s.date_text, "Sun, Aug 8, 2027");
  });
});

describe("yearly repeat", () => {
  const at = (s: string) => zonedToEpoch(ldt(s), BNE);
  const st = (date: string, now: string) => computeStatus({ target_date: date, timezone: BNE, repeat: "yearly" }, at(now));

  test("before the original date it behaves like a plain countdown", () => {
    const s = st("2027-03-10", "2027-03-01 12:00");
    assert.equal(s.repeat, "yearly");
    assert.equal(s.occurrence_date, "2027-03-10");
    assert.equal(s.anniversary, 0);
    assert.equal(s.day_delta, 9);
    assert.equal(s.since, null);
  });

  test("after the date it counts to the next occurrence, with the anniversary number", () => {
    const s = st("2020-03-10", "2027-03-11 08:00");
    assert.equal(s.occurrence_date, "2028-03-10");
    assert.equal(s.anniversary, 8);
    assert.equal(s.phase, "countdown");
    assert.match(s.summary, /8th anniversary$/);
    assert.equal(s.since!.years, 7);
    assert.equal(s.cycle_start_epoch_ms, at("2027-03-10 00:00"));
  });

  test("on the anniversary itself it is D-Day", () => {
    const s = st("2020-03-10", "2026-03-10 18:00");
    assert.equal(s.phase, "today");
    assert.equal(s.dday_label, "D-Day");
    assert.equal(s.anniversary, 6);
  });

  test("Feb 29 falls on Feb 28 in common years", () => {
    assert.equal(st("2024-02-29", "2026-01-01").occurrence_date, "2026-02-28");
    assert.equal(st("2024-02-29", "2027-12-01").occurrence_date, "2028-02-29");
  });

  test("first cycle starts at the original date", () => {
    assert.equal(st("2026-05-01", "2026-06-01").cycle_start_epoch_ms, at("2026-05-01 00:00"));
  });

  test("non-repeating items are unchanged", () => {
    const s = computeStatus({ target_date: "2020-03-10", timezone: BNE }, at("2027-03-11"));
    assert.equal(s.repeat, "none");
    assert.equal(s.phase, "milestone");
    assert.equal(s.occurrence_date, "2020-03-10");
    assert.equal(s.anniversary, null);
  });
});
