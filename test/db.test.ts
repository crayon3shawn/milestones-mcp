import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, type TestD1 } from "./helpers/d1.ts";
import {
  addStep,
  createMilestone,
  deleteMilestone,
  deleteStep,
  getMilestone,
  listCategories,
  listMilestones,
  NotFoundError,
  setPinned,
  toggleStep,
  updateMilestone,
  type CreateMilestoneInput,
} from "../src/db.ts";

const base = (over: Partial<CreateMilestoneInput> = {}): CreateMilestoneInput => ({
  title: "HR 駕照直考",
  target_date: "2027-08-08",
  mode: "countdown",
  timezone: "Australia/Brisbane",
  ...over,
});

let t: TestD1;
let db: D1Database;

beforeEach(() => {
  t = createTestDb();
  db = t.asD1();
});

function pinnedCount(userId: string): number {
  return Number(
    (t.raw.prepare("SELECT COUNT(*) AS c FROM milestones WHERE user_id = ? AND pinned = 1").get(userId) as { c: number }).c,
  );
}

describe("CRUD", () => {
  test("新增、讀取、更新、刪除", async () => {
    const m = await createMilestone(db, "alice", base({ note: "第一次考", category: "證照", target_time: "09:30" }));
    assert.equal(m.title, "HR 駕照直考");
    assert.equal(m.target_time, "09:30");
    assert.equal(m.category, "證照");
    assert.equal(m.pinned, 0);
    assert.deepEqual(m.steps, []);

    const updated = await updateMilestone(db, "alice", m.id, { title: "HR 駕照", target_time: null, note: null });
    assert.equal(updated.title, "HR 駕照");
    assert.equal(updated.target_time, null);
    assert.equal(updated.note, null);
    assert.equal(updated.category, "證照");

    await deleteMilestone(db, "alice", m.id);
    assert.equal(await getMilestone(db, "alice", m.id), null);
  });

  test("刪除項目會一併刪除步驟", async () => {
    const m = await createMilestone(db, "alice", base());
    await addStep(db, "alice", m.id, { title: "預約考試" });
    await addStep(db, "alice", m.id, { title: "體檢" });
    await deleteMilestone(db, "alice", m.id);
    const left = t.raw.prepare("SELECT COUNT(*) AS c FROM milestone_steps").get() as { c: number };
    assert.equal(Number(left.c), 0);
  });

  test("schema 拒絕不合法的 mode", async () => {
    await assert.rejects(createMilestone(db, "alice", base({ mode: "weird" as never })), /CHECK constraint/);
  });

  test("封存後預設列表不顯示，include_archived 才顯示", async () => {
    const a = await createMilestone(db, "alice", base({ title: "A" }));
    await createMilestone(db, "alice", base({ title: "B" }));
    await updateMilestone(db, "alice", a.id, { archived: true });
    assert.deepEqual((await listMilestones(db, "alice")).map((m) => m.title), ["B"]);
    assert.deepEqual(
      (await listMilestones(db, "alice", { includeArchived: true })).map((m) => m.title).sort(),
      ["A", "B"],
    );
    await updateMilestone(db, "alice", a.id, { archived: false });
    assert.equal((await listMilestones(db, "alice")).length, 2);
  });

  test("依分類篩選與分類清單", async () => {
    await createMilestone(db, "alice", base({ title: "簽證到期", category: "簽證" }));
    await createMilestone(db, "alice", base({ title: "駕照", category: "證照" }));
    await createMilestone(db, "alice", base({ title: "來澳洲", mode: "countup", target_date: "2025-06-22" }));
    await createMilestone(db, "bob", base({ title: "bob 的", category: "補助" }));
    assert.deepEqual((await listMilestones(db, "alice", { category: "簽證" })).map((m) => m.title), ["簽證到期"]);
    assert.deepEqual(await listCategories(db, "alice"), ["簽證", "證照"]);
  });

  test("釘選項目排在最前面", async () => {
    await createMilestone(db, "alice", base({ title: "早", target_date: "2027-01-01" }));
    await createMilestone(db, "alice", base({ title: "晚", target_date: "2028-01-01", pinned: true }));
    assert.deepEqual((await listMilestones(db, "alice")).map((m) => m.title), ["晚", "早"]);
  });
});

describe("使用者資料隔離", () => {
  test("其他使用者看不到、改不到、刪不到", async () => {
    const m = await createMilestone(db, "alice", base());
    const step = await addStep(db, "alice", m.id, { title: "預約考試" });

    assert.equal(await getMilestone(db, "bob", m.id), null);
    assert.equal((await listMilestones(db, "bob")).length, 0);
    await assert.rejects(updateMilestone(db, "bob", m.id, { title: "hack" }), NotFoundError);
    await assert.rejects(deleteMilestone(db, "bob", m.id), NotFoundError);
    await assert.rejects(addStep(db, "bob", m.id, { title: "x" }), NotFoundError);
    await assert.rejects(toggleStep(db, "bob", step.id), NotFoundError);
    await assert.rejects(deleteStep(db, "bob", step.id), NotFoundError);

    const still = await getMilestone(db, "alice", m.id);
    assert.equal(still!.title, "HR 駕照直考");
    assert.equal(still!.steps.length, 1);
    assert.equal(still!.steps[0]!.done, 0);
  });

  test("其他使用者釘選不影響彼此", async () => {
    const a = await createMilestone(db, "alice", base({ pinned: true }));
    const b = await createMilestone(db, "bob", base({ pinned: true }));
    assert.equal((await getMilestone(db, "alice", a.id))!.pinned, 1);
    assert.equal((await getMilestone(db, "bob", b.id))!.pinned, 1);
  });

  test("嘗試釘選別人的項目不會取消自己的釘選", async () => {
    const mine = await createMilestone(db, "bob", base({ pinned: true }));
    const alices = await createMilestone(db, "alice", base());
    await setPinned(db, "bob", alices.id, true);
    assert.equal((await getMilestone(db, "bob", mine.id))!.pinned, 1);
    assert.equal((await getMilestone(db, "alice", alices.id))!.pinned, 0);
  });
});

describe("釘選唯一性", () => {
  test("釘選新項目會自動取消原本的釘選", async () => {
    const a = await createMilestone(db, "alice", base({ title: "A", pinned: true }));
    const b = await createMilestone(db, "alice", base({ title: "B", pinned: true }));
    assert.equal((await getMilestone(db, "alice", a.id))!.pinned, 0);
    assert.equal((await getMilestone(db, "alice", b.id))!.pinned, 1);
    assert.equal(pinnedCount("alice"), 1);

    await updateMilestone(db, "alice", a.id, { pinned: true });
    assert.equal((await getMilestone(db, "alice", a.id))!.pinned, 1);
    assert.equal((await getMilestone(db, "alice", b.id))!.pinned, 0);
    assert.equal(pinnedCount("alice"), 1);
  });

  test("取消釘選", async () => {
    const a = await createMilestone(db, "alice", base({ pinned: true }));
    await updateMilestone(db, "alice", a.id, { pinned: false });
    assert.equal(pinnedCount("alice"), 0);
  });

  test("partial unique index 直接擋下第二個釘選", () => {
    t.raw.prepare("INSERT INTO milestones (user_id, title, target_date, pinned) VALUES ('alice', 'x', '2027-01-01', 1)").run();
    assert.throws(
      () => t.raw.prepare("INSERT INTO milestones (user_id, title, target_date, pinned) VALUES ('alice', 'y', '2027-01-01', 1)").run(),
      /UNIQUE constraint failed/,
    );
  });

  test("封存釘選項目時會取消釘選", async () => {
    const a = await createMilestone(db, "alice", base({ pinned: true }));
    const after = await updateMilestone(db, "alice", a.id, { archived: true });
    assert.equal(after.archived, 1);
    assert.equal(after.pinned, 0);
  });

  test("釘選已封存項目會同時取消封存", async () => {
    const a = await createMilestone(db, "alice", base());
    await updateMilestone(db, "alice", a.id, { archived: true });
    const after = await updateMilestone(db, "alice", a.id, { pinned: true });
    assert.equal(after.pinned, 1);
    assert.equal(after.archived, 0);
  });

  test("不能同時釘選並封存", async () => {
    const a = await createMilestone(db, "alice", base());
    await assert.rejects(updateMilestone(db, "alice", a.id, { pinned: true, archived: true }), /cannot be pinned and archived/);
  });
});

describe("里程碑步驟", () => {
  test("新增步驟會自動排序，切換完成狀態，刪除", async () => {
    const m = await createMilestone(db, "alice", base());
    const s1 = await addStep(db, "alice", m.id, { title: "預約考試", due_date: "2027-06-01" });
    const s2 = await addStep(db, "alice", m.id, { title: "體檢" });
    const s0 = await addStep(db, "alice", m.id, { title: "最前面", sort_order: -1 });
    assert.equal(s1.sort_order, 0);
    assert.equal(s2.sort_order, 1);
    assert.equal(s1.due_date, "2027-06-01");

    let got = await getMilestone(db, "alice", m.id);
    assert.deepEqual(got!.steps.map((s) => s.id), [s0.id, s1.id, s2.id]);

    assert.equal((await toggleStep(db, "alice", s1.id)).done, 1);
    assert.equal((await toggleStep(db, "alice", s1.id)).done, 0);
    assert.equal((await toggleStep(db, "alice", s1.id, true)).done, 1);
    assert.equal((await toggleStep(db, "alice", s1.id, true)).done, 1);
    assert.equal((await toggleStep(db, "alice", s1.id, false)).done, 0);

    await deleteStep(db, "alice", s2.id);
    got = await getMilestone(db, "alice", m.id);
    assert.equal(got!.steps.length, 2);
  });

  test("列表只帶出自己的步驟", async () => {
    const a = await createMilestone(db, "alice", base());
    const b = await createMilestone(db, "bob", base());
    await addStep(db, "alice", a.id, { title: "a1" });
    await addStep(db, "bob", b.id, { title: "b1" });
    const list = await listMilestones(db, "alice");
    assert.deepEqual(list[0]!.steps.map((s) => s.title), ["a1"]);
  });

  test("找不到的步驟", async () => {
    await assert.rejects(toggleStep(db, "alice", 999), /Step #999 not found/);
  });
});
