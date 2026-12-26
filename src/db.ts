/**
 * D1 資料存取層。所有查詢都以已驗證的 user_id 隔離，SQL 一律使用 bind 參數。
 */
import { ValidationError, type Mode } from "./time.ts";

export interface MilestoneRow {
  id: number;
  user_id: string;
  title: string;
  target_date: string;
  target_time: string | null;
  mode: Mode;
  timezone: string;
  note: string | null;
  category: string | null;
  pinned: number;
  archived: number;
  created_at: string;
  updated_at: string;
}

export interface StepRow {
  id: number;
  milestone_id: number;
  title: string;
  done: number;
  due_date: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface MilestoneWithSteps extends MilestoneRow {
  steps: StepRow[];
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
  mode: Mode;
  timezone: string;
  note?: string | null;
  category?: string | null;
  pinned?: boolean;
}

export interface UpdateMilestoneInput {
  title?: string;
  target_date?: string;
  target_time?: string | null;
  mode?: Mode;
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

export async function getMilestone(db: D1Database, userId: string, id: number): Promise<MilestoneWithSteps | null> {
  const row = await db
    .prepare("SELECT * FROM milestones WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .first<MilestoneRow>();
  if (!row) return null;
  const steps = await db
    .prepare("SELECT * FROM milestone_steps WHERE milestone_id = ? ORDER BY sort_order, id")
    .bind(id)
    .all<StepRow>();
  return { ...row, steps: steps.results ?? [] };
}

async function requireMilestone(db: D1Database, userId: string, id: number): Promise<MilestoneWithSteps> {
  const m = await getMilestone(db, userId, id);
  if (!m) throw new NotFoundError(`Milestone #${id} not found`);
  return m;
}

export async function listMilestones(
  db: D1Database,
  userId: string,
  opts: ListOptions = {},
): Promise<MilestoneWithSteps[]> {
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
  const milestones = rows.results ?? [];
  if (milestones.length === 0) return [];

  const steps = await db
    .prepare(
      `SELECT s.* FROM milestone_steps s
       JOIN milestones m ON m.id = s.milestone_id
       WHERE m.user_id = ?
       ORDER BY s.milestone_id, s.sort_order, s.id`,
    )
    .bind(userId)
    .all<StepRow>();
  const byMilestone = new Map<number, StepRow[]>();
  for (const s of steps.results ?? []) {
    const list = byMilestone.get(s.milestone_id) ?? [];
    list.push(s);
    byMilestone.set(s.milestone_id, list);
  }
  return milestones.map((m) => ({ ...m, steps: byMilestone.get(m.id) ?? [] }));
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

/** 取消此使用者其他項目的釘選（只在目標項目屬於該使用者時生效）。 */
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
): Promise<MilestoneWithSteps> {
  const ts = nowIso();
  const inserted = await db
    .prepare(
      `INSERT INTO milestones
         (user_id, title, target_date, target_time, mode, timezone, note, category, pinned, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
       RETURNING id`,
    )
    .bind(
      userId,
      input.title,
      input.target_date,
      input.target_time ?? null,
      input.mode,
      input.timezone,
      input.note ?? null,
      input.category ?? null,
      ts,
      ts,
    )
    .first<{ id: number }>();
  if (!inserted) throw new Error("insert into milestones returned no row");
  if (input.pinned) await setPinned(db, userId, inserted.id, true);
  return requireMilestone(db, userId, inserted.id);
}

/**
 * 釘選／取消釘選。釘選時以 D1 batch（單一交易）先取消其他釘選再釘選目標，
 * 搭配 partial unique index 保證每個使用者最多一個釘選項目。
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
): Promise<MilestoneWithSteps> {
  await requireMilestone(db, userId, id);
  const ts = nowIso();
  const sets: string[] = [];
  const params: (string | number | null)[] = [];
  const fields = ["title", "target_date", "target_time", "mode", "timezone", "note", "category"] as const;
  for (const f of fields) {
    if (patch[f] !== undefined) {
      sets.push(`${f} = ?`);
      params.push(patch[f] ?? null);
    }
  }
  if (patch.archived !== undefined) {
    sets.push("archived = ?");
    params.push(patch.archived ? 1 : 0);
    // 封存時一併取消釘選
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

export async function deleteMilestone(db: D1Database, userId: string, id: number): Promise<MilestoneWithSteps> {
  const existing = await requireMilestone(db, userId, id);
  await db.batch([
    db
      .prepare(
        "DELETE FROM milestone_steps WHERE milestone_id = ? AND milestone_id IN (SELECT id FROM milestones WHERE user_id = ?)",
      )
      .bind(id, userId),
    db.prepare("DELETE FROM milestones WHERE id = ? AND user_id = ?").bind(id, userId),
  ]);
  return existing;
}

export interface AddStepInput {
  title: string;
  due_date?: string | null;
  sort_order?: number;
  done?: boolean;
}

export async function addStep(
  db: D1Database,
  userId: string,
  milestoneId: number,
  input: AddStepInput,
): Promise<StepRow> {
  await requireMilestone(db, userId, milestoneId);
  const ts = nowIso();
  let sortOrder = input.sort_order;
  if (sortOrder === undefined) {
    const max = await db
      .prepare("SELECT COALESCE(MAX(sort_order), -1) AS m FROM milestone_steps WHERE milestone_id = ?")
      .bind(milestoneId)
      .first<{ m: number }>();
    sortOrder = (max?.m ?? -1) + 1;
  }
  const row = await db
    .prepare(
      `INSERT INTO milestone_steps (milestone_id, title, done, due_date, sort_order, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM milestones WHERE id = ? AND user_id = ?)
       RETURNING *`,
    )
    .bind(milestoneId, input.title, input.done ? 1 : 0, input.due_date ?? null, sortOrder, ts, ts, milestoneId, userId)
    .first<StepRow>();
  if (!row) throw new NotFoundError(`Milestone #${milestoneId} not found`);
  await touchMilestone(db, userId, milestoneId, ts);
  return row;
}

async function getOwnedStep(db: D1Database, userId: string, stepId: number): Promise<StepRow> {
  const step = await db
    .prepare(
      `SELECT s.* FROM milestone_steps s
       JOIN milestones m ON m.id = s.milestone_id
       WHERE s.id = ? AND m.user_id = ?`,
    )
    .bind(stepId, userId)
    .first<StepRow>();
  if (!step) throw new NotFoundError(`Step #${stepId} not found`);
  return step;
}

async function touchMilestone(db: D1Database, userId: string, milestoneId: number, ts: string): Promise<void> {
  await db
    .prepare("UPDATE milestones SET updated_at = ? WHERE id = ? AND user_id = ?")
    .bind(ts, milestoneId, userId)
    .run();
}

/** 切換步驟完成狀態；未指定 done 時反轉目前狀態。 */
export async function toggleStep(db: D1Database, userId: string, stepId: number, done?: boolean): Promise<StepRow> {
  const step = await getOwnedStep(db, userId, stepId);
  const next = done === undefined ? (step.done ? 0 : 1) : done ? 1 : 0;
  const ts = nowIso();
  const row = await db
    .prepare(
      `UPDATE milestone_steps SET done = ?, updated_at = ?
       WHERE id = ? AND milestone_id IN (SELECT id FROM milestones WHERE user_id = ?)
       RETURNING *`,
    )
    .bind(next, ts, stepId, userId)
    .first<StepRow>();
  if (!row) throw new NotFoundError(`Step #${stepId} not found`);
  await touchMilestone(db, userId, step.milestone_id, ts);
  return row;
}

export async function deleteStep(db: D1Database, userId: string, stepId: number): Promise<StepRow> {
  const step = await getOwnedStep(db, userId, stepId);
  await db
    .prepare(
      "DELETE FROM milestone_steps WHERE id = ? AND milestone_id IN (SELECT id FROM milestones WHERE user_id = ?)",
    )
    .bind(stepId, userId)
    .run();
  await touchMilestone(db, userId, step.milestone_id, nowIso());
  return step;
}
