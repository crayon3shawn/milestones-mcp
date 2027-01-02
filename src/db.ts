/**
 * D1 data access. Every query is scoped to the authenticated user_id and uses bind parameters.
 */
import { ValidationError } from "./time.ts";

export interface DayCountRow {
  id: number;
  user_id: string;
  title: string;
  date: string;
  timezone: string;
  note: string | null;
  category: string | null;
  pinned: number;
  archived: number;
  created_at: string;
  updated_at: string;
}

export { ValidationError };

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export interface CreateDayCountInput {
  title: string;
  date: string;
  timezone: string;
  note?: string | null;
  category?: string | null;
  pinned?: boolean;
}

export interface UpdateDayCountInput {
  title?: string;
  date?: string;
  timezone?: string;
  note?: string | null;
  category?: string | null;
  pinned?: boolean;
  archived?: boolean;
}

export interface ListOptions {
  includeArchived?: boolean;
  category?: string | null;
}

const nowIso = () => new Date().toISOString();

export async function ensureUser(db: D1Database, userId: string): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO users (id) VALUES (?)").bind(userId).run();
}

export async function getDayCount(db: D1Database, userId: string, id: number): Promise<DayCountRow | null> {
  const row = await db
    .prepare("SELECT * FROM day_counts WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .first<DayCountRow>();
  return row ?? null;
}

async function requireDayCount(db: D1Database, userId: string, id: number): Promise<DayCountRow> {
  const m = await getDayCount(db, userId, id);
  if (!m) throw new NotFoundError(`Day Count #${id} not found`);
  return m;
}

export async function listDayCounts(
  db: D1Database,
  userId: string,
  opts: ListOptions = {},
): Promise<DayCountRow[]> {
  const where = ["user_id = ?"];
  const params: (string | number)[] = [userId];
  if (!opts.includeArchived) where.push("archived = 0");
  if (opts.category) {
    where.push("category = ?");
    params.push(opts.category);
  }
  const rows = await db
    .prepare(
      `SELECT * FROM day_counts WHERE ${where.join(" AND ")}
       ORDER BY pinned DESC, archived ASC, date ASC, id ASC`,
    )
    .bind(...params)
    .all<DayCountRow>();
  return rows.results ?? [];
}

export async function listCategories(db: D1Database, userId: string): Promise<string[]> {
  const rows = await db
    .prepare(
      "SELECT DISTINCT category FROM day_counts WHERE user_id = ? AND category IS NOT NULL AND category <> '' ORDER BY category",
    )
    .bind(userId)
    .all<{ category: string }>();
  return (rows.results ?? []).map((r) => r.category);
}

/** Unpin this user's other items (only takes effect if the target item belongs to the user). */
function unpinOthersStmt(db: D1Database, userId: string, keepId: number, ts: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE day_counts SET pinned = 0, updated_at = ?
       WHERE user_id = ? AND pinned = 1 AND id <> ?
         AND EXISTS (SELECT 1 FROM day_counts WHERE id = ? AND user_id = ?)`,
    )
    .bind(ts, userId, keepId, keepId, userId);
}

export async function createDayCount(
  db: D1Database,
  userId: string,
  input: CreateDayCountInput,
): Promise<DayCountRow> {
  const ts = nowIso();
  const inserted = await db
    .prepare(
      `INSERT INTO day_counts
         (user_id, title, date, timezone, note, category, pinned, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
       RETURNING id`,
    )
    .bind(
      userId,
      input.title,
      input.date,
      input.timezone,
      input.note ?? null,
      input.category ?? null,
      ts,
      ts,
    )
    .first<{ id: number }>();
  if (!inserted) throw new Error("insert into day_counts returned no row");
  if (input.pinned) await setPinned(db, userId, inserted.id, true);
  return requireDayCount(db, userId, inserted.id);
}

/**
 * Pin / unpin. Pinning runs a D1 batch (one transaction) that unpins the others first;
 * together with a partial unique index this guarantees at most one pinned item per user.
 */
export async function setPinned(db: D1Database, userId: string, id: number, pinned: boolean): Promise<void> {
  const ts = nowIso();
  if (!pinned) {
    await db
      .prepare("UPDATE day_counts SET pinned = 0, updated_at = ? WHERE id = ? AND user_id = ?")
      .bind(ts, id, userId)
      .run();
    return;
  }
  await db.batch([
    unpinOthersStmt(db, userId, id, ts),
    db
      .prepare("UPDATE day_counts SET pinned = 1, archived = 0, updated_at = ? WHERE id = ? AND user_id = ?")
      .bind(ts, id, userId),
  ]);
}

export async function updateDayCount(
  db: D1Database,
  userId: string,
  id: number,
  patch: UpdateDayCountInput,
): Promise<DayCountRow> {
  await requireDayCount(db, userId, id);
  const ts = nowIso();
  const sets: string[] = [];
  const params: (string | number | null)[] = [];
  const fields = ["title", "date", "timezone", "note", "category"] as const;
  for (const f of fields) {
    if (patch[f] !== undefined) {
      sets.push(`${f} = ?`);
      params.push(patch[f] ?? null);
    }
  }
  if (patch.archived !== undefined) {
    sets.push("archived = ?");
    params.push(patch.archived ? 1 : 0);
    // Archiving also unpins
    if (patch.archived && patch.pinned === undefined) sets.push("pinned = 0");
  }
  if (patch.pinned === false) sets.push("pinned = 0");

  const statements: D1PreparedStatement[] = [];
  if (sets.length) {
    sets.push("updated_at = ?");
    params.push(ts);
    statements.push(
      db
        .prepare(`UPDATE day_counts SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`)
        .bind(...params, id, userId),
    );
  }
  if (patch.pinned === true) {
    if (patch.archived === true) throw new ValidationError("An item cannot be pinned and archived at the same time");
    statements.push(unpinOthersStmt(db, userId, id, ts));
    statements.push(
      db
        .prepare("UPDATE day_counts SET pinned = 1, archived = 0, updated_at = ? WHERE id = ? AND user_id = ?")
        .bind(ts, id, userId),
    );
  }
  if (statements.length) await db.batch(statements);
  return requireDayCount(db, userId, id);
}

export async function deleteDayCount(db: D1Database, userId: string, id: number): Promise<DayCountRow> {
  const existing = await requireDayCount(db, userId, id);
  await db.prepare("DELETE FROM day_counts WHERE id = ? AND user_id = ?").bind(id, userId).run();
  return existing;
}
