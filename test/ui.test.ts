/**
 * The card's live D-Day calculation (inline script in src/ui.ts) must match src/time.ts exactly.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { APP_HTML } from "../src/ui.ts";
import { computeStatus } from "../src/time.ts";

type Live = { phase: string; delta: number; label: string; sub: string };

function loadLiveStatus(): (item: unknown, now: number) => Live {
  const script = /<script>([\s\S]*)<\/script>/.exec(APP_HTML)![1]!;
  const start = script.indexOf("// ---------- D-Day math");
  const end = script.indexOf("var PHASE_TEXT");
  assert.ok(start > 0 && end > start, "D-Day math block markers not found");
  return new Function(script.slice(start, end) + "\nreturn liveStatus;")() as (item: unknown, now: number) => Live;
}

const liveStatus = loadLiveStatus();

describe("UI live status stays in sync with src/time.ts", () => {
  const zones = ["Australia/Brisbane", "Australia/Sydney", "America/Los_Angeles", "Asia/Taipei", "Europe/London", "Pacific/Kiritimati"];
  const targets = ["2024-02-29", "2025-06-22", "2026-03-08", "2026-10-04", "2026-12-24", "2026-12-25", "2026-12-26", "2027-01-01", "2027-08-08"];
  const nows = [
    Date.UTC(2026, 11, 24, 23, 21, 49),
    Date.UTC(2026, 11, 25, 13, 59, 59),
    Date.UTC(2026, 11, 25, 14, 0, 0),
    Date.UTC(2026, 9, 3, 15, 30, 0),
    Date.UTC(2026, 2, 8, 9, 59, 59),
    Date.UTC(2026, 2, 8, 10, 0, 0),
  ];

  test("phase, day delta and D-Day label match for every combination", () => {
    let checked = 0;
    for (const timezone of zones) {
      for (const target_date of targets) {
        for (const target_time of [null, "09:30", "23:59"]) {
          for (const now of nows) {
            const s = computeStatus({ target_date, target_time, timezone }, now);
            const item = { target_date, target_time, timezone, status: s };
            const live = liveStatus(item, now);
            const ctx = `${timezone} ${target_date} ${target_time} @ ${new Date(now).toISOString()}`;
            assert.equal(live.phase, s.phase, ctx);
            assert.equal(live.delta, s.day_delta, ctx);
            assert.equal(live.label, s.dday_label, ctx);
            if (s.phase === "milestone") assert.equal(live.sub, `${s.elapsed!.ymd_text} ago`, ctx);
            if (s.phase === "today") assert.equal(live.sub, "It's today!", ctx);
            if (s.phase === "countdown") assert.equal(live.sub, `${s.remaining!.days}d ${s.remaining!.clock} left`, ctx);
            checked++;
          }
        }
      }
    }
    assert.equal(checked, zones.length * targets.length * 3 * nows.length);
  });
});

describe("UI content", () => {
  test("English UI with no Chinese text and no step / checkbox features", () => {
    assert.match(APP_HTML, /<html lang="en">/);
    assert.doesNotMatch(APP_HTML, /[\u3400-\u9fff\uff00-\uffef\u3000-\u303f]/);
    assert.doesNotMatch(APP_HTML, /milestone_step|steps|progress|role: "checkbox"/i);
    assert.doesNotMatch(APP_HTML, /f-mode|MODE_LABELS/);
    assert.match(APP_HTML, /All D-Days/);
  });
});
