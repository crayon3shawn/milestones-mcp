/**
 * The browser-side day math (src/ui-shared.ts) must match src/time.ts; both pages must parse.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { dashboardHtml } from "../src/dashboard.ts";
import { computeStatus } from "../src/time.ts";
import { APP_HTML } from "../src/ui.ts";
import { SHARED_JS } from "../src/ui-shared.ts";

const shared = new Function(
  "document",
  `${SHARED_JS}\nreturn { liveStatus: liveStatus, labelText: labelText, dateText: dateText, setLocale: setLocale, MESSAGES: MESSAGES };`,
)({ documentElement: {} }) as {
  liveStatus: (item: { date: string; timezone: string }, now: number) => { phase: string; count: number };
  labelText: (st: unknown) => string;
  dateText: (item: { date: string }) => string;
  setLocale: (tag: string) => void;
  MESSAGES: Record<string, Record<string, unknown>>;
};

const scripts = (html: string) => [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);

describe("browser day math stays in sync with src/time.ts", () => {
  test("phase, count, label and date match for every combination", () => {
    shared.setLocale("en-AU");
    const zones = ["Australia/Brisbane", "Australia/Sydney", "America/Los_Angeles", "Europe/London", "Pacific/Kiritimati", "Bad/Zone"];
    const dates = ["2024-02-29", "2025-06-22", "2026-10-04", "2026-12-24", "2026-12-25", "2026-12-26", "2027-08-08"];
    const nows = [
      Date.UTC(2026, 11, 24, 23, 21, 49),
      Date.UTC(2026, 11, 25, 13, 59, 59),
      Date.UTC(2026, 11, 25, 14, 0, 0),
      Date.UTC(2026, 9, 3, 15, 30, 0),
      Date.UTC(2026, 2, 8, 10, 0, 0),
    ];
    for (const timezone of zones) {
      for (const date of dates) {
        for (const now of nows) {
          const s = computeStatus({ date, timezone }, now);
          const live = shared.liveStatus({ date, timezone }, now);
          const ctx = `${timezone} ${date} @ ${new Date(now).toISOString()}`;
          assert.deepEqual(live, { phase: s.phase, count: s.count }, ctx);
          assert.equal(shared.labelText(live), s.label, ctx);
          assert.equal(shared.dateText({ date }), s.date_text, ctx);
        }
      }
    }
  });

  test("Chinese wording", () => {
    shared.setLocale("zh-Hant-TW");
    assert.equal(shared.labelText({ phase: "countdown", count: 1 }), "還有 1 天");
    assert.equal(shared.labelText({ phase: "today", count: 0 }), "今日");
    assert.equal(shared.labelText({ phase: "day_n", count: 551 }), "第 551 天");
    assert.equal(shared.dateText({ date: "2025-07-01" }), "2025 年 7 月 1 日（二）");
  });
});

describe("pages", () => {
  for (const [name, html] of [["card", APP_HTML], ["dashboard", dashboardHtml("abc")]] as const) {
    test(`${name}: scripts parse, no placeholders or style attributes left`, () => {
      assert.ok(scripts(html).length > 0);
      for (const s of scripts(html)) assert.doesNotThrow(() => new Function(s));
      assert.doesNotMatch(html, /__[A-Z_]+__/);
      assert.doesNotMatch(html, /\sstyle="/);
      assert.doesNotMatch(html, /milestone|D-Day/i);
    });
  }

  test("en and zh-TW dictionaries define the same keys", () => {
    assert.deepEqual(Object.keys(shared.MESSAGES["zh-TW"]!).sort(), Object.keys(shared.MESSAGES.en!).sort());
  });

  test("the dashboard asks before showing archived items and has no write actions", () => {
    const html = dashboardHtml("abc");
    assert.match(html, /id="archived" aria-pressed="false"/);
    assert.doesNotMatch(html, /method: "POST"|_day_count\b/);
  });
});
