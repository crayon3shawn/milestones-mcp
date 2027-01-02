import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { computeStatus, dateIn, dayDelta, formatDate, isValidTimeZone, parseDate } from "../src/time.ts";

const BNE = "Australia/Brisbane";

describe("parsing & validation", () => {
  test("parseDate only accepts real dates", () => {
    assert.deepEqual(parseDate("2027-08-08"), { year: 2027, month: 8, day: 8 });
    assert.deepEqual(parseDate("2024-02-29"), { year: 2024, month: 2, day: 29 });
    assert.deepEqual(parseDate("2000-02-29"), { year: 2000, month: 2, day: 29 });
    for (const bad of ["1900-02-29", "2023-02-29", "2027-02-30", "2027-04-31", "2027-13-01", "2027-00-10", "2027-01-00", "0000-01-01", "2027-8-8", "hello"]) {
      assert.equal(parseDate(bad), null, bad);
    }
  });

  test("time zone validation", () => {
    assert.equal(isValidTimeZone(BNE), true);
    assert.equal(isValidTimeZone("Asia/Taipei"), true);
    assert.equal(isValidTimeZone("Mars/Olympus"), false);
    assert.equal(isValidTimeZone(""), false);
  });

  test("date with weekday", () => {
    assert.equal(formatDate({ year: 2027, month: 8, day: 8 }), "Sun, Aug 8, 2027");
    assert.equal(formatDate({ year: 2024, month: 2, day: 29 }), "Thu, Feb 29, 2024");
  });
});

describe("calendar days", () => {
  test("dayDelta crosses leap days and year boundaries", () => {
    assert.equal(dayDelta({ year: 2026, month: 12, day: 31 }, { year: 2026, month: 12, day: 25 }), 6);
    assert.equal(dayDelta({ year: 2026, month: 12, day: 20 }, { year: 2026, month: 12, day: 25 }), -5);
    assert.equal(dayDelta({ year: 2028, month: 3, day: 1 }, { year: 2028, month: 2, day: 28 }), 2);
    assert.equal(dayDelta({ year: 2027, month: 1, day: 1 }, { year: 2026, month: 12, day: 31 }), 1);
  });

  test("dateIn uses the zone's calendar date", () => {
    const t = Date.UTC(2026, 11, 24, 15);
    assert.deepEqual(dateIn(t, BNE), { year: 2026, month: 12, day: 25 });
    assert.deepEqual(dateIn(t, "UTC"), { year: 2026, month: 12, day: 24 });
  });
});

describe("computeStatus", () => {
  const now = Date.UTC(2027, 0, 2, 2); // 2027-01-02 in Brisbane and UTC

  test("counts down to 1 the day before, shows Today, then Day 2 the day after", () => {
    const at = (date: string) => {
      const { phase, count, label } = computeStatus({ date, timezone: BNE }, now);
      return { phase, count, label };
    };
    assert.deepEqual(at("2027-02-06"), { phase: "countdown", count: 35, label: "35 days left" });
    assert.deepEqual(at("2027-01-03"), { phase: "countdown", count: 1, label: "1 day left" });
    assert.deepEqual(at("2027-01-02"), { phase: "today", count: 0, label: "Today" });
    assert.deepEqual(at("2027-01-01"), { phase: "day_n", count: 2, label: "Day 2" });
    assert.deepEqual(at("2025-07-01"), { phase: "day_n", count: 551, label: "Day 551" });
  });

  test("the number changes exactly at local midnight, also when UTC is on another date", () => {
    const midnight = Date.UTC(2026, 11, 25, 14); // 2026-12-26 00:00 in Brisbane
    const label = (ms: number) => computeStatus({ date: "2026-12-26", timezone: BNE }, ms).label;
    assert.equal(label(midnight - 1), "1 day left");
    assert.equal(label(midnight), "Today");
    assert.equal(label(midnight + 86_400_000 - 1), "Today");
    assert.equal(label(midnight + 86_400_000), "Day 2");
    assert.equal(computeStatus({ date: "2026-12-26", timezone: "America/Los_Angeles" }, midnight).label, "1 day left");
  });

  test("DST transitions do not skew the count (Australia/Sydney, 23-hour day on 2026-10-04)", () => {
    const sydNow = Date.UTC(2026, 9, 3, 2); // 2026-10-03 12:00 in Sydney
    assert.equal(computeStatus({ date: "2026-10-05", timezone: "Australia/Sydney" }, sydNow).count, 2);
    assert.equal(computeStatus({ date: "2026-10-01", timezone: "Australia/Sydney" }, sydNow).count, 3);
  });

  test("today and date_text; an invalid zone falls back to UTC", () => {
    const s = computeStatus({ date: "2027-08-08", timezone: "Bad/Zone" }, now);
    assert.equal(s.today, "2027-01-02");
    assert.equal(s.date_text, "Sun, Aug 8, 2027");
  });
});
