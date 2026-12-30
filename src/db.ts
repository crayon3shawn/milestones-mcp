/**
 * D1 data access. Every query is scoped to the authenticated user_id and uses bind parameters.
 */
import { ValidationError } from "./time.ts";

export interface MilestoneRow {
  id: number;
  user_id: string;
  title: string;
  target_date: string;
  target_time: string | null;
  /** Legacy column from 0001_init.sql; ignored by the D-Day model (always the DB default). */
  mode?: string;
  timezone: string;
  note: string | null;
  category: string | null;
  /** "none" | "yearly" (0003_repeat.sql) */
  repeat?: string;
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

export interface CreateMilestoneInput {
  title: string;
  target_date: string;
  target_time?: string | null;
  timezone: string;
  note?: string | null;
  category?: string | null;
  repeat?: "none" | "yearly";
  pinned?: boolean;
}

export interface UpdateMilestoneInput {
  title?: string;
  target_date?: string;
  target_time?: string | null;
  timezone?: string;
  note?: string | null;
  category?: string | null;
  repeat?: "none" | "yearly";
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

export async function getMilestone(db: D1Database, userId: string, id: number): Promise<MilestoneRow | null> {
  const row = await db
    .prepare("SELECT * FROM milestones WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .first<MilestoneRow>();
  return row ?? null;
}

async function requireMilestone(db: D1Database, userId: string, id: number): Promise<MilestoneRow> {
  const m = await getMilestone(db, userId, id);
  if (!m) throw new NotFoundError(`Milestone #${id} not found`);
  return m;
}

export async function listMilestones(
  db: D1Database,
  userId: string,
  opts: ListOptions = {},
): Promise<MilestoneRow[]> {
  const where = ["user_id = ?"];
  const params: (string | number)[] = [userId];
  if (!opts.includeArchived) where.push("archived = 0");
  if (opts.category) {
    where.push("category = ?");
    params.push(opts.category);
  }
  const rows = await db
    .prepare(
      `SELECT * FROM milestones WHERE ${where.join(" AND ")}
       ORDER BY pinned DESC, archived ASC, target_date ASC, COALESCE(target_time, '00:00') ASC, id ASC`,
    )
    .bind(...params)
    .all<MilestoneRow>();
  return rows.results ?? [];
}

export async function listCategories(db: D1Database, userId: string): Promise<string[]> {
  const rows = await db
    .prepare(
      "SELECT DISTINCT category FROM milestones WHERE user_id = ? AND category IS NOT NULL AND category <> '' ORDER BY category",
    )
    .bind(userId)
    .all<{ category: string }>();
  return (rows.results ?? []).map((r) => r.category);
}

/** Unpin this user's other items (only takes effect if the target item belongs to the user). */
function unpinOthersStmt(db: D1Database, userId: string, keepId: number, ts: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE milestones SET pinned = 0, updated_at = ?
       WHERE user_id = ? AND pinned = 1 AND id <> ?
         AND EXISTS (SELECT 1 FROM milestones WHERE id = ? AND user_id = ?)`,
    )
    .bind(ts, userId, keepId, keepId, userId);
}

export async function createMilestone(
  db: D1Database,
  userId: string,
  input: CreateMilestoneInput,
): Promise<MilestoneRow> {
  const ts = nowIso();
  const inserted = await db
    .prepare(
      `INSERT INTO milestones
         (user_id, title, target_date, target_time, timezone, note, category, repeat, pinned, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
       RETURNING id`,
    )
    .bind(
      userId,
      input.title,
      input.target_date,
      input.target_time ?? null,
      input.timezone,
      input.note ?? null,
      input.category ?? null,
      input.repeat ?? "none",
      ts,
      ts,
    )
    .first<{ id: number }>();
  if (!inserted) throw new Error("insert into milestones returned no row");
  if (input.pinned) await setPinned(db, userId, inserted.id, true);
  return requireMilestone(db, userId, inserted.id);
}

/**
 * Pin / unpin. Pinning runs a D1 batch (one transaction) that unpins the others first;
 * together with a partial unique index this guarantees at most one pinned item per user.
 */
export async function setPinned(db: D1Database, userId: string, id: number, pinned: boolean): Promise<void> {
  const ts = nowIso();
  if (!pinned) {
    await db
      .prepare("UPDATE milestones SET pinned = 0, updated_at = ? WHERE id = ? AND user_id = ?")
      .bind(ts, id, userId)
      .run();
    return;
  }
  await db.batch([
    unpinOthersStmt(db, userId, id, ts),
    db
      .prepare("UPDATE milestones SET pinned = 1, archived = 0, updated_at = ? WHERE id = ? AND user_id = ?")
      .bind(ts, id, userId),
  ]);
}

export async function updateMilestone(
  db: D1Database,
  userId: string,
  id: number,
  patch: UpdateMilestoneInput,
): Promise<MilestoneRow> {
  await requireMilestone(db, userId, id);
  const ts = nowIso();
  const sets: string[] = [];
  const params: (string | number | null)[] = [];
  const fields = ["title", "target_date", "target_time", "timezone", "note", "category", "repeat"] as const;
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
        .prepare(`UPDATE milestones SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`)
        .bind(...params, id, userId),
    );
  }
  if (patch.pinned === true) {
    if (patch.archived === true) throw new ValidationError("An item cannot be pinned and archived at the same time");
    statements.push(unpinOthersStmt(db, userId, id, ts));
    statements.push(
      db
        .prepare("UPDATE milestones SET pinned = 1, archived = 0, updated_at = ? WHERE id = ? AND user_id = ?")
        .bind(ts, id, userId),
    );
  }
  if (statements.length) await db.batch(statements);
  return requireMilestone(db, userId, id);
}

export async function deleteMilestone(db: D1Database, userId: string, id: number): Promise<MilestoneRow> {
  const existing = await requireMilestone(db, userId, id);
  await db.prepare("DELETE FROM milestones WHERE id = ? AND user_id = ?").bind(id, userId).run();
  return existing;
}
