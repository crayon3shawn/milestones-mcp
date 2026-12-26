/**
 * server.ts 的純函式：pinned_only 精簡模式。
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { pinnedOnlyText, toMilestoneView, toPinnedOnly, type ListData } from "../src/server.ts";
import type { MilestoneWithSteps } from "../src/db.ts";

const NOW = Date.parse("2026-01-01T00:00:00Z");

function row(id: number, over: Partial<MilestoneWithSteps> = {}): MilestoneWithSteps {
  return {
    id,
    user_id: "alice",
    title: `項目 ${id}`,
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
    steps: [],
    ...over,
  } as MilestoneWithSteps;
}

function list(rows: MilestoneWithSteps[]): ListData {
  const milestones = rows.map((r) => toMilestoneView(r, NOW));
  const pinned = milestones.find((m) => m.pinned) ?? null;
  return {
    now_ms: NOW,
    default_timezone: "Australia/Brisbane",
    include_archived: false,
    category: null,
    categories: ["證照"],
    pinned_id: pinned ? pinned.id : null,
    count: milestones.length,
    milestones,
  };
}

describe("toPinnedOnly", () => {
  test("有釘選：只保留釘選項目並標記 pinned_only", () => {
    const steps = [
      { id: 1, milestone_id: 2, title: "預約", done: 1, due_date: null, sort_order: 0, created_at: "", updated_at: "" },
      { id: 2, milestone_id: 2, title: "體檢", done: 0, due_date: null, sort_order: 1, created_at: "", updated_at: "" },
    ] as unknown as MilestoneWithSteps["steps"];
    const data = toPinnedOnly(list([row(1), row(2, { pinned: 1, category: "證照", steps }), row(3)]));
    assert.equal(data.pinned_only, true);
    assert.equal(data.count, 1);
    assert.equal(data.total_count, 3);
    assert.equal(data.pinned_id, 2);
    assert.deepEqual(data.milestones.map((m) => m.id), [2]);
    assert.deepEqual(data.milestones[0]!.progress, { done: 1, total: 2, text: "1/2 done" });
    assert.deepEqual(data.categories, ["證照"]);
    assert.match(pinnedOnlyText(data), /^Pinned item:\n📌 #2 項目 2/);
  });

  test("無釘選：milestones 為空，文字為友善提示且不列出清單", () => {
    const data = toPinnedOnly(list([row(1), row(2)]));
    assert.equal(data.pinned_only, true);
    assert.equal(data.count, 0);
    assert.equal(data.total_count, 2);
    assert.equal(data.pinned_id, null);
    assert.deepEqual(data.milestones, []);
    const text = pinnedOnlyText(data);
    assert.match(text, /No item is pinned/);
    assert.match(text, /2 items in total/);
    assert.doesNotMatch(text, /項目 1|項目 2/);
  });

  test("完全沒有項目", () => {
    const data = toPinnedOnly(list([]));
    assert.equal(data.total_count, 0);
    assert.deepEqual(data.milestones, []);
    assert.equal(pinnedOnlyText(data), "No item is pinned and there are no items yet.");
  });

  test("已封存的釘選項目不算", () => {
    const data = toPinnedOnly(list([row(1, { pinned: 1, archived: 1 }), row(2)]));
    assert.deepEqual(data.milestones, []);
    assert.equal(data.pinned_id, null);
  });

  test("不修改原始資料", () => {
    const src = list([row(1, { pinned: 1 }), row(2)]);
    toPinnedOnly(src);
    assert.equal(src.count, 2);
    assert.equal(src.milestones.length, 2);
    assert.equal((src as any).pinned_only, undefined);
  });
});
