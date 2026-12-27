import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, type TestD1 } from "./helpers/d1.ts";
import {
  createMilestone,
  deleteMilestone,
  getMilestone,
  listCategories,
  listMilestones,
  NotFoundError,
  setPinned,
  updateMilestone,
  type CreateMilestoneInput,
} from "../src/db.ts";

const base = (over: Partial<CreateMilestoneInput> = {}): CreateMilestoneInput => ({
  title: "Driving test",
  target_date: "2027-08-08",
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

describe("migrations", () => {
  test("0002 drops milestone_steps but keeps the milestones table (and its legacy mode column)", () => {
    const tables = (t.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
      (r) => r.name,
    );
    assert.ok(!tables.includes("milestone_steps"));
    assert.ok(tables.includes("milestones"));
    const cols = (t.raw.prepare("PRAGMA table_info(milestones)").all() as { name: string }[]).map((c) => c.name);
    assert.ok(cols.includes("mode"));
  });
});

describe("CRUD", () => {
  test("create, read, update, delete", async () => {
    const m = await createMilestone(db, "alice", base({ note: "First attempt", category: "License", target_time: "09:30" }));
    assert.equal(m.title, "Driving test");
    assert.equal(m.target_time, "09:30");
    assert.equal(m.category, "License");
    assert.equal(m.pinned, 0);
    assert.equal((m as unknown as { steps?: unknown }).steps, undefined);

    const updated = await updateMilestone(db, "alice", m.id, { title: "Driving test (HR)", target_time: null, note: null });
    assert.equal(updated.title, "Driving test (HR)");
    assert.equal(updated.target_time, null);
    assert.equal(updated.note, null);
    assert.equal(updated.category, "License");

    await deleteMilestone(db, "alice", m.id);
    assert.equal(await getMilestone(db, "alice", m.id), null);
  });

  test("legacy mode column falls back to its DB default", async () => {
    const m = await createMilestone(db, "alice", base());
    assert.equal(m.mode, "auto");
  });

  test("archived items are hidden by default and shown with includeArchived", async () => {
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

  test("category filter and category list", async () => {
    await createMilestone(db, "alice", base({ title: "Visa expiry", category: "Visa" }));
    await createMilestone(db, "alice", base({ title: "Driving test", category: "License" }));
    await createMilestone(db, "alice", base({ title: "Moved to Australia", target_date: "2025-06-22" }));
    await createMilestone(db, "bob", base({ title: "bob's", category: "Benefits" }));
    assert.deepEqual((await listMilestones(db, "alice", { category: "Visa" })).map((m) => m.title), ["Visa expiry"]);
    assert.deepEqual(await listCategories(db, "alice"), ["License", "Visa"]);
  });

  test("pinned item is listed first", async () => {
    await createMilestone(db, "alice", base({ title: "Early", target_date: "2027-01-01" }));
    await createMilestone(db, "alice", base({ title: "Late", target_date: "2028-01-01", pinned: true }));
    assert.deepEqual((await listMilestones(db, "alice")).map((m) => m.title), ["Late", "Early"]);
  });
});

describe("user isolation", () => {
  test("other users cannot read, update or delete", async () => {
    const m = await createMilestone(db, "alice", base());

    assert.equal(await getMilestone(db, "bob", m.id), null);
    assert.equal((await listMilestones(db, "bob")).length, 0);
    await assert.rejects(updateMilestone(db, "bob", m.id, { title: "hack" }), NotFoundError);
    await assert.rejects(deleteMilestone(db, "bob", m.id), /Milestone #\d+ not found/);

    const still = await getMilestone(db, "alice", m.id);
    assert.equal(still!.title, "Driving test");
  });

  test("pins of different users are independent", async () => {
    const a = await createMilestone(db, "alice", base({ pinned: true }));
    const b = await createMilestone(db, "bob", base({ pinned: true }));
    assert.equal((await getMilestone(db, "alice", a.id))!.pinned, 1);
    assert.equal((await getMilestone(db, "bob", b.id))!.pinned, 1);
  });

  test("trying to pin someone else's item does not unpin your own", async () => {
    const mine = await createMilestone(db, "bob", base({ pinned: true }));
    const alices = await createMilestone(db, "alice", base());
    await setPinned(db, "bob", alices.id, true);
    assert.equal((await getMilestone(db, "bob", mine.id))!.pinned, 1);
    assert.equal((await getMilestone(db, "alice", alices.id))!.pinned, 0);
  });
});

describe("single pinned item", () => {
  test("pinning a new item unpins the previous one", async () => {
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

  test("unpin", async () => {
    const a = await createMilestone(db, "alice", base({ pinned: true }));
    await updateMilestone(db, "alice", a.id, { pinned: false });
    assert.equal(pinnedCount("alice"), 0);
  });

  test("partial unique index rejects a second pinned row", () => {
    t.raw.prepare("INSERT INTO milestones (user_id, title, target_date, pinned) VALUES ('alice', 'x', '2027-01-01', 1)").run();
    assert.throws(
      () => t.raw.prepare("INSERT INTO milestones (user_id, title, target_date, pinned) VALUES ('alice', 'y', '2027-01-01', 1)").run(),
      /UNIQUE constraint failed/,
    );
  });

  test("archiving a pinned item unpins it", async () => {
    const a = await createMilestone(db, "alice", base({ pinned: true }));
    const after = await updateMilestone(db, "alice", a.id, { archived: true });
    assert.equal(after.archived, 1);
    assert.equal(after.pinned, 0);
  });

  test("pinning an archived item unarchives it", async () => {
    const a = await createMilestone(db, "alice", base());
    await updateMilestone(db, "alice", a.id, { archived: true });
    const after = await updateMilestone(db, "alice", a.id, { pinned: true });
    assert.equal(after.pinned, 1);
    assert.equal(after.archived, 0);
  });

  test("cannot pin and archive at the same time", async () => {
    const a = await createMilestone(db, "alice", base());
    await assert.rejects(
      updateMilestone(db, "alice", a.id, { pinned: true, archived: true }),
      /cannot be pinned and archived at the same time/,
    );
  });
});
