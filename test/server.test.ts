/**
 * Pure functions in server.ts: display order, card summary and pinned_only compact mode.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { pinnedOnlyText, sortDayCounts, toCardSummary, toDayCountView, toPinnedOnly, type ListData } from "../src/server.ts";
import type { DayCountRow } from "../src/db.ts";

const NOW = Date.parse("2026-01-01T00:00:00Z");

function row(id: number, over: Partial<DayCountRow> = {}): DayCountRow {
  return {
    id,
    user_id: "alice",
    title: `Item ${id}`,
    date: "2099-08-08",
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

function list(rows: DayCountRow[]): ListData {
  const day_counts = rows.map((r) => toDayCountView(r, NOW));
  const pinned = day_counts.find((m) => m.pinned) ?? null;
  return {
    now_ms: NOW,
    default_timezone: "Australia/Brisbane",
    include_archived: false,
    category: null,
    categories: ["License"],
    pinned_id: pinned ? pinned.id : null,
    count: day_counts.length,
    day_counts,
  };
}

describe("toPinnedOnly", () => {
  test("with a pinned item: keeps only that item and sets pinned_only", () => {
    const data = toPinnedOnly(list([row(1), row(2, { pinned: 1, category: "License" }), row(3)]));
    assert.equal(data.pinned_only, true);
    assert.equal(data.count, 1);
    assert.equal(data.total_count, 3);
    assert.equal(data.pinned_id, 2);
    assert.deepEqual(data.day_counts.map((m) => m.id), [2]);
    assert.deepEqual(data.categories, ["License"]);
    assert.match(pinnedOnlyText(data), /^Pinned item:\n📌 #2 Item 2/);
  });

  test("without a pinned item: empty day_counts and a friendly hint, no list", () => {
    const data = toPinnedOnly(list([row(1), row(2)]));
    assert.equal(data.pinned_only, true);
    assert.equal(data.count, 0);
    assert.equal(data.total_count, 2);
    assert.equal(data.pinned_id, null);
    assert.deepEqual(data.day_counts, []);
    const text = pinnedOnlyText(data);
    assert.match(text, /No item is pinned yet/);
    assert.match(text, /2 items in total/);
    assert.doesNotMatch(text, /Item 1|Item 2/);
  });

  test("no items at all", () => {
    const data = toPinnedOnly(list([]));
    assert.equal(data.total_count, 0);
    assert.deepEqual(data.day_counts, []);
    assert.equal(pinnedOnlyText(data), "No item is pinned yet, and there are no items.");
  });

  test("an archived pinned item does not count", () => {
    const data = toPinnedOnly(list([row(1, { pinned: 1, archived: 1 }), row(2)]));
    assert.deepEqual(data.day_counts, []);
    assert.equal(data.pinned_id, null);
  });

  test("does not mutate the input", () => {
    const src = list([row(1, { pinned: 1 }), row(2)]);
    toPinnedOnly(src);
    assert.equal(src.count, 2);
    assert.equal(src.day_counts.length, 2);
    assert.equal((src as any).pinned_only, undefined);
  });
});

describe("display order and card summary", () => {
  const views = () =>
    [
      row(1, { date: "2025-06-01" }), // Day 215
      row(2, { date: "2030-05-01" }),
      row(3, { date: "2026-01-01" }), // today
      row(4, { date: "2026-01-02", archived: 1 }),
      row(5, { date: "2025-12-31" }), // Day 2
      row(6, { date: "2025-01-01", pinned: 1 }),
      row(7, { date: "2028-01-01" }),
    ].map((r) => toDayCountView(r, NOW));

  test("pinned, today, soonest countdowns, most recent Day N, then archived", () => {
    assert.deepEqual(sortDayCounts(views()).map((m) => m.id), [6, 3, 7, 2, 5, 1, 4]);
  });

  test("card: pinned plus the first 3 others; total excludes archived", () => {
    const card = toCardSummary(views());
    assert.equal(card.pinned?.id, 6);
    assert.deepEqual(card.others.map((m) => m.id), [3, 7, 2]);
    assert.equal(card.total, 6);
  });

  test("past items still reach the card when nothing is upcoming", () => {
    const card = toCardSummary([row(1, { date: "2025-06-01" })].map((r) => toDayCountView(r, NOW)));
    assert.deepEqual(card.others.map((m) => m.id), [1]);
  });

  test("empty list and archived pin", () => {
    assert.deepEqual(toCardSummary([]), { change: null, pinned: null, others: [], total: 0 });
    assert.equal(toCardSummary([toDayCountView(row(1, { pinned: 1, archived: 1 }), NOW)]).pinned, null);
  });
});
