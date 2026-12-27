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
  test("English is the default language and no step / mode features remain", () => {
    assert.match(APP_HTML, /<html lang="en">/);
    assert.match(APP_HTML, /var locale = "en";/);
    assert.doesNotMatch(APP_HTML, /milestone_step|steps|progress|role: "checkbox"/i);
    assert.doesNotMatch(APP_HTML, /f-mode|MODE_LABELS|modeLabel|countup|count-up/i);
    // no step / mode wording in the zh-TW dictionary either
    assert.doesNotMatch(APP_HTML, /步驟|模式|正數累計|自動（/);
    assert.match(APP_HTML, /All D-Days/);
  });

  test("Chinese text only appears inside the zh-TW dictionary", () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(APP_HTML)![1]!;
    const start = script.indexOf('"zh-TW": {');
    const end = script.indexOf("function pickLocale");
    assert.ok(start > 0 && end > start);
    const outside = APP_HTML.replace(script.slice(start, end), "");
    assert.doesNotMatch(outside, /[\u3400-\u9fff\uff00-\uffef\u3000-\u303f]/);
  });

  test("en and zh-TW dictionaries define the same keys", () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(APP_HTML)![1]!;
    const start = script.indexOf("var MESSAGES");
    const end = script.indexOf("function pickLocale");
    const messages = new Function(`${script.slice(start, end)}\nreturn MESSAGES;`)() as Record<string, Record<string, unknown>>;
    assert.deepEqual(Object.keys(messages["zh-TW"]!).sort(), Object.keys(messages.en!).sort());
  });

  test("no decorative accents or redundant helper copy", () => {
    assert.doesNotMatch(APP_HTML, /inset 3px 0 0/);
    assert.doesNotMatch(APP_HTML, /\.card\.up|pin-on|tagMilestone|PHASE_CLASS/);
    assert.doesNotMatch(APP_HTML, /padding: 48px/);
    // phase pills are shown only for today; routine phases rely on the D-N / D+N label
    assert.match(APP_HTML, /if \(st\.phase === "today"\) count\.appendChild/);
  });

  test("appInfo version comes from package.json", () => {
    assert.doesNotMatch(APP_HTML, /__APP_VERSION__/);
  });
});
