import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, type TestD1 } from "./helpers/d1.ts";
import {
  createDayCount,
  deleteDayCount,
  getDayCount,
  listCategories,
  listDayCounts,
  NotFoundError,
  setPinned,
  updateDayCount,
  type CreateDayCountInput,
} from "../src/db.ts";

const base = (over: Partial<CreateDayCountInput> = {}): CreateDayCountInput => ({
  title: "Driving test",
  date: "2027-08-08",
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
    (t.raw.prepare("SELECT COUNT(*) AS c FROM day_counts WHERE user_id = ? AND pinned = 1").get(userId) as { c: number }).c,
  );
}

describe("CRUD", () => {
  test("create, read, update, delete", async () => {
    const m = await createDayCount(db, "alice", base({ note: "First attempt", category: "License" }));
    assert.equal(m.title, "Driving test");
    assert.equal(m.category, "License");
    assert.equal(m.pinned, 0);

    const updated = await updateDayCount(db, "alice", m.id, { title: "Driving test (HR)", note: null });
    assert.equal(updated.title, "Driving test (HR)");
    assert.equal(updated.note, null);
    assert.equal(updated.category, "License");

    await deleteDayCount(db, "alice", m.id);
    assert.equal(await getDayCount(db, "alice", m.id), null);
  });

  test("archived items are hidden by default and shown with includeArchived", async () => {
    const a = await createDayCount(db, "alice", base({ title: "A" }));
    await createDayCount(db, "alice", base({ title: "B" }));
    await updateDayCount(db, "alice", a.id, { archived: true });
    assert.deepEqual((await listDayCounts(db, "alice")).map((m) => m.title), ["B"]);
    assert.deepEqual(
      (await listDayCounts(db, "alice", { includeArchived: true })).map((m) => m.title).sort(),
      ["A", "B"],
    );
    await updateDayCount(db, "alice", a.id, { archived: false });
    assert.equal((await listDayCounts(db, "alice")).length, 2);
  });

  test("category filter and category list", async () => {
    await createDayCount(db, "alice", base({ title: "Visa expiry", category: "Visa" }));
    await createDayCount(db, "alice", base({ title: "Driving test", category: "License" }));
    await createDayCount(db, "alice", base({ title: "Moved to Australia", date: "2025-06-22" }));
    await createDayCount(db, "bob", base({ title: "bob's", category: "Benefits" }));
    assert.deepEqual((await listDayCounts(db, "alice", { category: "Visa" })).map((m) => m.title), ["Visa expiry"]);
    assert.deepEqual(await listCategories(db, "alice"), ["License", "Visa"]);
  });

  test("pinned item is listed first", async () => {
    await createDayCount(db, "alice", base({ title: "Early", date: "2027-01-01" }));
    await createDayCount(db, "alice", base({ title: "Late", date: "2028-01-01", pinned: true }));
    assert.deepEqual((await listDayCounts(db, "alice")).map((m) => m.title), ["Late", "Early"]);
  });
});

describe("user isolation", () => {
  test("other users cannot read, update or delete", async () => {
    const m = await createDayCount(db, "alice", base());

    assert.equal(await getDayCount(db, "bob", m.id), null);
    assert.equal((await listDayCounts(db, "bob")).length, 0);
    await assert.rejects(updateDayCount(db, "bob", m.id, { title: "hack" }), NotFoundError);
    await assert.rejects(deleteDayCount(db, "bob", m.id), /Day Count #\d+ not found/);

    const still = await getDayCount(db, "alice", m.id);
    assert.equal(still!.title, "Driving test");
  });

  test("pins of different users are independent", async () => {
    const a = await createDayCount(db, "alice", base({ pinned: true }));
    const b = await createDayCount(db, "bob", base({ pinned: true }));
    assert.equal((await getDayCount(db, "alice", a.id))!.pinned, 1);
    assert.equal((await getDayCount(db, "bob", b.id))!.pinned, 1);
  });

  test("trying to pin someone else's item does not unpin your own", async () => {
    const mine = await createDayCount(db, "bob", base({ pinned: true }));
    const alices = await createDayCount(db, "alice", base());
    await setPinned(db, "bob", alices.id, true);
    assert.equal((await getDayCount(db, "bob", mine.id))!.pinned, 1);
    assert.equal((await getDayCount(db, "alice", alices.id))!.pinned, 0);
  });
});

describe("single pinned item", () => {
  test("pinning a new item unpins the previous one", async () => {
    const a = await createDayCount(db, "alice", base({ title: "A", pinned: true }));
    const b = await createDayCount(db, "alice", base({ title: "B", pinned: true }));
    assert.equal((await getDayCount(db, "alice", a.id))!.pinned, 0);
    assert.equal((await getDayCount(db, "alice", b.id))!.pinned, 1);
    assert.equal(pinnedCount("alice"), 1);

    await updateDayCount(db, "alice", a.id, { pinned: true });
    assert.equal((await getDayCount(db, "alice", a.id))!.pinned, 1);
    assert.equal((await getDayCount(db, "alice", b.id))!.pinned, 0);
    assert.equal(pinnedCount("alice"), 1);
  });

  test("unpin", async () => {
    const a = await createDayCount(db, "alice", base({ pinned: true }));
    await updateDayCount(db, "alice", a.id, { pinned: false });
    assert.equal(pinnedCount("alice"), 0);
  });

  test("partial unique index rejects a second pinned row", () => {
    t.raw.prepare("INSERT INTO day_counts (user_id, title, date, pinned) VALUES ('alice', 'x', '2027-01-01', 1)").run();
    assert.throws(
      () => t.raw.prepare("INSERT INTO day_counts (user_id, title, date, pinned) VALUES ('alice', 'y', '2027-01-01', 1)").run(),
      /UNIQUE constraint failed/,
    );
  });

  test("archiving a pinned item unpins it", async () => {
    const a = await createDayCount(db, "alice", base({ pinned: true }));
    const after = await updateDayCount(db, "alice", a.id, { archived: true });
    assert.equal(after.archived, 1);
    assert.equal(after.pinned, 0);
  });

  test("pinning an archived item unarchives it", async () => {
    const a = await createDayCount(db, "alice", base());
    await updateDayCount(db, "alice", a.id, { archived: true });
    const after = await updateDayCount(db, "alice", a.id, { pinned: true });
    assert.equal(after.pinned, 1);
    assert.equal(after.archived, 0);
  });

  test("cannot pin and archive at the same time", async () => {
    const a = await createDayCount(db, "alice", base());
    await assert.rejects(
      updateDayCount(db, "alice", a.id, { pinned: true, archived: true }),
      /cannot be pinned and archived at the same time/,
    );
  });
});
