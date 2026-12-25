/**
 * 測試用 D1 相容層：以 node:sqlite（in-memory）實作 prepare/bind/first/all/run/batch，
 * 並套用 migrations/ 內的真實 schema。
 */
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Param = string | number | null;

const READS = /^\s*(SELECT|WITH)\b|\bRETURNING\b/i;

class Statement {
  private readonly db: DatabaseSync;
  readonly sql: string;
  private readonly params: Param[];

  constructor(db: DatabaseSync, sql: string, params: Param[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...params: unknown[]): Statement {
    for (const p of params) {
      if (p === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported");
      if (typeof p === "boolean") throw new Error("測試 D1：請以 0/1 綁定布林值");
    }
    return new Statement(this.db, this.sql, params as Param[]);
  }

  async first<T>(col?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.params) as Record<string, unknown> | undefined;
    if (!row) return null;
    return (col ? row[col] : { ...row }) as T;
  }

  async all<T>(): Promise<{ results: T[]; success: true; meta: Record<string, unknown> }> {
    const rows = this.db.prepare(this.sql).all(...this.params) as Record<string, unknown>[];
    return { results: rows.map((r) => ({ ...r })) as T[], success: true, meta: {} };
  }

  async run(): Promise<{ results: unknown[]; success: true; meta: { changes: number; last_row_id: number } }> {
    if (READS.test(this.sql)) {
      const res = await this.all();
      return { results: res.results, success: true, meta: { changes: res.results.length, last_row_id: 0 } };
    }
    const info = this.db.prepare(this.sql).run(...this.params);
    return {
      results: [],
      success: true,
      meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
    };
  }
}

export class TestD1 {
  readonly raw: DatabaseSync;

  constructor() {
    this.raw = new DatabaseSync(":memory:");
    this.raw.exec("PRAGMA foreign_keys = ON;");
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      this.raw.exec(readFileSync(join(dir, file), "utf8"));
    }
  }

  prepare(sql: string): Statement {
    return new Statement(this.raw, sql);
  }

  /** 與 D1 相同：整批在單一交易中執行，任何一句失敗就全部回滾。 */
  async batch(statements: Statement[]): Promise<unknown[]> {
    this.raw.exec("BEGIN");
    try {
      const results = [];
      for (const s of statements) results.push(await s.run());
      this.raw.exec("COMMIT");
      return results;
    } catch (err) {
      this.raw.exec("ROLLBACK");
      throw err;
    }
  }

  async exec(sql: string): Promise<void> {
    this.raw.exec(sql);
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }
}

export function createTestDb(users: string[] = ["alice", "bob"]): TestD1 {
  const db = new TestD1();
  for (const u of users) db.raw.prepare("INSERT INTO users (id) VALUES (?)").run(u);
  return db;
}
