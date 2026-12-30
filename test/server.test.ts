/**
 * Pure functions in server.ts: views and pinned_only compact mode.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { pinnedOnlyText, toMilestoneView, toPinnedOnly, type ListData } from "../src/server.ts";
import type { MilestoneRow } from "../src/db.ts";

const NOW = Date.parse("2026-01-01T00:00:00Z");

function row(id: number, over: Partial<MilestoneRow> = {}): MilestoneRow {
  return {
    id,
    user_id: "alice",
    title: `Item ${id}`,
    target_date: "2099-08-08",
    target_time: null,
    mode: "auto",
    timezone: "Australia/Brisbane",
    note: null,
    category: null,
    pinned: 0,
    archived: 0,
    created_at: "2026-01-01 00:00:00",
    updated_at: "2026-01-01 00:00:00",
    ...over,
  };
}

function list(rows: MilestoneRow[]): ListData {
  const milestones = rows.map((r) => toMilestoneView(r, NOW));
  const pinned = milestones.find((m) => m.pinned) ?? null;
  return {
    now_ms: NOW,
    default_timezone: "Australia/Brisbane",
    include_archived: false,
    category: null,
    categories: ["License"],
    pinned_id: pinned ? pinned.id : null,
    count: milestones.length,
    milestones,
  };
}

describe("toMilestoneView", () => {
  test("exposes D-Day status and no mode / steps / progress", () => {
    const v = toMilestoneView(row(1, { target_date: "2026-01-03" }), NOW); // Brisbane today = 2026-01-01
    assert.equal(v.status.dday_label, "D-2");
    assert.equal(v.status.day_delta, 2);
    assert.equal(v.status.phase, "countdown");
    for (const k of ["mode", "steps", "progress"]) assert.ok(!(k in v), k);
  });

  test("ignores the legacy mode column", () => {
    const a = toMilestoneView(row(1, { target_date: "2025-12-01", mode: "countdown" }), NOW);
    const b = toMilestoneView(row(2, { target_date: "2025-12-01", mode: "countup" }), NOW);
    assert.equal(a.status.dday_label, "D+31");
    assert.deepEqual(a.status, b.status);
  });
});

describe("toPinnedOnly", () => {
  test("with a pinned item: keeps only that item and sets pinned_only", () => {
    const data = toPinnedOnly(list([row(1), row(2, { pinned: 1, category: "License" }), row(3)]));
    assert.equal(data.pinned_only, true);
    assert.equal(data.count, 1);
    assert.equal(data.total_count, 3);
    assert.equal(data.pinned_id, 2);
    assert.deepEqual(data.milestones.map((m) => m.id), [2]);
    assert.deepEqual(data.categories, ["License"]);
    assert.match(pinnedOnlyText(data), /^Pinned item:\n📌 #2 Item 2/);
  });

  test("without a pinned item: empty milestones and a friendly hint, no list", () => {
    const data = toPinnedOnly(list([row(1), row(2)]));
    assert.equal(data.pinned_only, true);
    assert.equal(data.count, 0);
    assert.equal(data.total_count, 2);
    assert.equal(data.pinned_id, null);
    assert.deepEqual(data.milestones, []);
    const text = pinnedOnlyText(data);
    assert.match(text, /No item is pinned yet/);
    assert.match(text, /2 items in total/);
    assert.doesNotMatch(text, /Item 1|Item 2/);
  });

  test("no items at all", () => {
    const data = toPinnedOnly(list([]));
    assert.equal(data.total_count, 0);
    assert.deepEqual(data.milestones, []);
    assert.equal(pinnedOnlyText(data), "No item is pinned yet, and there are no items.");
  });

  test("an archived pinned item does not count", () => {
    const data = toPinnedOnly(list([row(1, { pinned: 1, archived: 1 }), row(2)]));
    assert.deepEqual(data.milestones, []);
    assert.equal(data.pinned_id, null);
  });

  test("does not mutate the input", () => {
    const src = list([row(1, { pinned: 1 }), row(2)]);
    toPinnedOnly(src);
    assert.equal(src.count, 2);
    assert.equal(src.milestones.length, 2);
    assert.equal((src as any).pinned_only, undefined);
  });
});

describe("slim card summary", () => {
  test("pinned + next 3 upcoming (soonest first), excluding pinned, archived and past", async () => {
    const { toCardSummary, CARD_NEXT_LIMIT } = await import("../src/server.ts");
    const views = [
      row(1, { target_date: "2099-01-01", pinned: 1 }),
      row(2, { target_date: "2030-05-01" }),
      row(3, { target_date: "2028-01-01" }),
      row(4, { target_date: "2029-01-01", archived: 1 }),
      row(5, { target_date: "2020-01-01" }),
      row(6, { target_date: "2031-01-01" }),
      row(7, { target_date: "2032-01-01" }),
    ].map((r) => toMilestoneView(r, NOW));
    const card = toCardSummary(views);
    assert.equal(CARD_NEXT_LIMIT, 3);
    assert.equal(card.pinned?.id, 1);
    assert.deepEqual(card.next.map((m) => m.id), [3, 2, 6]);
    assert.equal(card.upcoming_count, 5);
    assert.equal(card.past_count, 1);
  });

  test("empty list and archived pin", async () => {
    const { toCardSummary } = await import("../src/server.ts");
    assert.deepEqual(toCardSummary([]), { pinned: null, next: [], upcoming_count: 0, past_count: 0 });
    const card = toCardSummary([toMilestoneView(row(1, { pinned: 1, archived: 1 }), NOW)]);
    assert.equal(card.pinned, null);
    assert.equal(card.next.length, 0);
  });
});
