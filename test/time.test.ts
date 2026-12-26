import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  addMonthsClamped,
  calendarDiff,
  computeStatus,
  daysInMonth,
  epochToZoned,
  formatDate,
  formatYearsMonthsDays,
  isValidTimeZone,
  parseDate,
  parseTime,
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

describe("解析與驗證", () => {
  test("parseDate 驗證真實存在的日期", () => {
    assert.deepEqual(parseDate("2027-08-08"), { year: 2027, month: 8, day: 8 });
    assert.deepEqual(parseDate("2024-02-29"), { year: 2024, month: 2, day: 29 });
    assert.equal(parseDate("2023-02-29"), null);
    assert.equal(parseDate("2027-02-30"), null);
    assert.equal(parseDate("2027-13-01"), null);
    assert.equal(parseDate("2027-8-8"), null);
    assert.equal(parseDate("hello"), null);
  });

  test("parseTime 只接受 24 小時制 HH:MM", () => {
    assert.deepEqual(parseTime("09:30"), { hour: 9, minute: 30 });
    assert.deepEqual(parseTime("23:59"), { hour: 23, minute: 59 });
    assert.equal(parseTime("24:00"), null);
    assert.equal(parseTime("9:30"), null);
    assert.equal(parseTime("09:60"), null);
  });

  test("時區驗證", () => {
    assert.equal(isValidTimeZone("Australia/Brisbane"), true);
    assert.equal(isValidTimeZone("Asia/Taipei"), true);
    assert.equal(isValidTimeZone("Mars/Olympus"), false);
    assert.equal(isValidTimeZone(""), false);
  });

  test("閏年與月份天數", () => {
    assert.equal(daysInMonth(2024, 2), 29);
    assert.equal(daysInMonth(2023, 2), 28);
    assert.equal(daysInMonth(1900, 2), 28);
    assert.equal(daysInMonth(2000, 2), 29);
    assert.equal(daysInMonth(2027, 4), 30);
  });
});

describe("Australia/Brisbane 時區（UTC+10、無日光節約）", () => {
  test("位移全年固定 +10 小時", () => {
    assert.equal(timeZoneOffsetMs(Date.UTC(2026, 0, 15), BNE), 10 * 3600_000);
    assert.equal(timeZoneOffsetMs(Date.UTC(2026, 6, 15), BNE), 10 * 3600_000);
  });

  test("當地 00:00 等於前一天 UTC 14:00", () => {
    assert.equal(targetEpoch("2027-08-08", null, BNE), Date.UTC(2027, 7, 7, 14, 0, 0));
    assert.equal(targetEpoch("2027-08-08", "09:30", BNE), Date.UTC(2027, 7, 7, 23, 30, 0));
  });

  test("UTC 跨日時當地日期已是隔天", () => {
    // UTC 2026-12-24 15:00 = Brisbane 2026-12-25 01:00
    assert.deepEqual(epochToZoned(Date.UTC(2026, 11, 24, 15, 0, 0), BNE), ldt("2026-12-25 01:00:00"));
  });

  test("日光節約時區也能正確換算（Australia/Sydney）", () => {
    // 1 月為 AEDT（+11），7 月為 AEST（+10）
    assert.equal(zonedToEpoch(ldt("2026-01-10 00:00"), "Australia/Sydney"), Date.UTC(2026, 0, 9, 13));
    assert.equal(zonedToEpoch(ldt("2026-07-10 00:00"), "Australia/Sydney"), Date.UTC(2026, 6, 9, 14));
  });
});

describe("日曆月計算", () => {
  test("月底夾到該月最後一天", () => {
    assert.deepEqual(addMonthsClamped({ year: 2023, month: 1, day: 31 }, 1), { year: 2023, month: 2, day: 28 });
    assert.deepEqual(addMonthsClamped({ year: 2024, month: 1, day: 31 }, 1), { year: 2024, month: 2, day: 29 });
    assert.deepEqual(addMonthsClamped({ year: 2024, month: 3, day: 31 }, 1), { year: 2024, month: 4, day: 30 });
    assert.deepEqual(addMonthsClamped({ year: 2024, month: 11, day: 30 }, 3), { year: 2025, month: 2, day: 28 });
    assert.deepEqual(addMonthsClamped({ year: 2024, month: 2, day: 29 }, 12), { year: 2025, month: 2, day: 28 });
  });

  test("1/31 到 2/28（平年）算整整 1 個月", () => {
    assert.deepEqual(calendarDiff(ldt("2023-01-31"), ldt("2023-02-28")), {
      years: 0, months: 1, days: 0, hours: 0, minutes: 0, seconds: 0,
    });
  });

  test("閏年：1/31 到 2/28 還差 1 天、到 2/29 才滿 1 個月", () => {
    assert.equal(calendarDiff(ldt("2024-01-31"), ldt("2024-02-28")).days, 28);
    assert.equal(calendarDiff(ldt("2024-01-31"), ldt("2024-02-28")).months, 0);
    assert.deepEqual(
      { ...calendarDiff(ldt("2024-01-31"), ldt("2024-02-29")) },
      { years: 0, months: 1, days: 0, hours: 0, minutes: 0, seconds: 0 },
    );
  });

  test("2/29 出生到隔年 2/28 算滿 1 年", () => {
    const d = calendarDiff(ldt("2024-02-29"), ldt("2025-02-28"));
    assert.equal(d.years, 1);
    assert.equal(d.months, 0);
    assert.equal(d.days, 0);
  });

  test("一年半：2025-06-24 到 2026-12-24", () => {
    const d = calendarDiff(ldt("2025-06-24"), ldt("2026-12-27 15:20:05"));
    assert.deepEqual(d, { years: 1, months: 6, days: 3, hours: 15, minutes: 20, seconds: 5 });
  });

  test("未滿一個月時以天數表示", () => {
    const d = calendarDiff(ldt("2026-12-20 10:00"), ldt("2027-01-19 09:00"));
    assert.equal(d.months, 0);
    assert.equal(d.days, 29);
    assert.equal(d.hours, 23);
  });

  test("結束早於開始時回傳 0", () => {
    assert.deepEqual(calendarDiff(ldt("2027-01-01"), ldt("2026-01-01")), {
      years: 0, months: 0, days: 0, hours: 0, minutes: 0, seconds: 0,
    });
  });

  test("「X 年 Y 個月 · Z 天」格式", () => {
    assert.equal(formatYearsMonthsDays({ years: 1, months: 6, days: 3 }), "1 year 6 months · 3 days");
    assert.equal(formatYearsMonthsDays({ years: 0, months: 6, days: 3 }), "6 months · 3 days");
    assert.equal(formatYearsMonthsDays({ years: 2, months: 0, days: 0 }), "2 years · 0 days");
    assert.equal(formatYearsMonthsDays({ years: 0, months: 0, days: 12 }), "12 days");
    assert.equal(formatYearsMonthsDays({ years: 0, months: 0, days: 0 }), "0 days");
  });

  test("日期含星期", () => {
    assert.equal(formatDate("2027-08-08"), "Sun, Aug 8, 2027");
    assert.equal(formatDate("2024-02-29", "09:30"), "Thu, Feb 29, 2024 09:30");
  });
});

describe("computeStatus", () => {
  // Brisbane 2026-12-25 09:21:49（UTC 2026-12-24 23:21:49）
  const now = Date.UTC(2026, 11, 24, 23, 21, 49);

  test("countdown：剩餘天、時、分、秒", () => {
    const s = computeStatus({ target_date: "2026-12-31", mode: "countdown", timezone: BNE }, now);
    // 目標 = Brisbane 12/31 00:00 = UTC 12/30 14:00，相差 5 天 14:38:11
    assert.equal(s.effective_mode, "countdown");
    assert.equal(s.expired, false);
    assert.equal(s.remaining!.days, 5);
    assert.equal(s.remaining!.hms_text, "14h 38m 11s");
    assert.equal(s.remaining!.clock, "14:38:11");
    assert.equal(s.summary, "5 days 14h 38m 11s left");
    assert.equal(s.elapsed, null);
  });

  test("countdown 已過期", () => {
    const s = computeStatus({ target_date: "2026-12-20", mode: "countdown", timezone: BNE }, now);
    assert.equal(s.expired, true);
    assert.equal(s.remaining!.total_ms, 0);
    assert.equal(s.summary, "Expired (5 days ago)");
  });

  test("countup：已過 X 年 Y 個月 · Z 天", () => {
    const s = computeStatus({ target_date: "2025-06-22", mode: "countup", timezone: BNE }, now);
    assert.equal(s.effective_mode, "countup");
    assert.equal(s.elapsed!.years, 1);
    assert.equal(s.elapsed!.months, 6);
    assert.equal(s.elapsed!.days, 3);
    assert.equal(s.elapsed!.ymd_text, "1 year 6 months · 3 days");
    assert.equal(s.summary, "1 year 6 months · 3 days since");
    assert.equal(s.elapsed!.total_days, 551);
  });

  test("countup 以當地日期判斷跨日（不是 UTC 日期）", () => {
    // UTC 仍是 12/24，但 Brisbane 已是 12/25：從 12/24 起算應已過 1 天
    const s = computeStatus({ target_date: "2026-12-24", mode: "countup", timezone: BNE }, now);
    assert.equal(s.elapsed!.days, 1);
    assert.equal(s.elapsed!.ymd_text, "1 day");
  });

  test("countup 目標在未來時為 0 並標示尚未開始", () => {
    const s = computeStatus({ target_date: "2027-01-01", mode: "countup", timezone: BNE }, now);
    assert.equal(s.elapsed!.total_ms, 0);
    assert.match(s.summary, /^Not started yet/);
  });

  test("auto：未來顯示倒數，到期後轉為正數累計", () => {
    const item = { target_date: "2026-12-26", target_time: "12:00", mode: "auto" as const, timezone: BNE };
    const before = computeStatus(item, now);
    assert.equal(before.effective_mode, "countdown");
    assert.equal(before.remaining!.days, 1);
    const target = targetEpoch("2026-12-26", "12:00", BNE);
    const after = computeStatus(item, target + 3 * 86400_000 + 5000);
    assert.equal(after.effective_mode, "countup");
    assert.equal(after.expired, false);
    assert.equal(after.elapsed!.days, 3);
    const exact = computeStatus(item, target);
    assert.equal(exact.effective_mode, "countup");
  });

  test("無效時區退回預設 UTC", () => {
    const s = computeStatus({ target_date: "2027-08-08", mode: "countdown", timezone: "Bad/Zone" }, now);
    assert.equal(s.target_epoch_ms, Date.UTC(2027, 7, 8, 0));
  });

  test("其他時區（Asia/Taipei UTC+8）", () => {
    const s = computeStatus({ target_date: "2027-08-08", mode: "countdown", timezone: "Asia/Taipei" }, now);
    assert.equal(s.target_epoch_ms, Date.UTC(2027, 7, 7, 16));
    assert.equal(s.date_text, "Sun, Aug 8, 2027");
  });
});
