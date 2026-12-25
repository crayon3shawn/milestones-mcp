-- milestones-mcp 初始資料表
-- 套用：wrangler d1 migrations apply milestones-mcp --local | --remote

CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,
  name        TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 只存 API key 的 SHA-256（hex，64 字元），永遠不存原始 key
CREATE TABLE IF NOT EXISTS api_keys (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_hash      TEXT NOT NULL UNIQUE CHECK (length(key_hash) = 64),
  label         TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at  TEXT,
  revoked_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);

CREATE TABLE IF NOT EXISTS milestones (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  target_date  TEXT NOT NULL CHECK (target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  target_time  TEXT CHECK (target_time IS NULL OR target_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  mode         TEXT NOT NULL DEFAULT 'auto' CHECK (mode IN ('countdown', 'countup', 'auto')),
  timezone     TEXT NOT NULL DEFAULT 'Australia/Brisbane',
  note         TEXT,
  category     TEXT,
  pinned       INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  archived     INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_milestones_user ON milestones(user_id, archived, target_date);

-- 每個使用者最多只能有一個釘選項目
CREATE UNIQUE INDEX IF NOT EXISTS idx_milestones_one_pinned
  ON milestones(user_id) WHERE pinned = 1;

CREATE TABLE IF NOT EXISTS milestone_steps (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  milestone_id  INTEGER NOT NULL REFERENCES milestones(id) ON DELETE CASCADE,
  title         TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  done          INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  due_date      TEXT CHECK (due_date IS NULL OR due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  sort_order    INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_steps_milestone ON milestone_steps(milestone_id, sort_order);
