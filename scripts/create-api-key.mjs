#!/usr/bin/env node
/**
 * 產生新的 API key：
 *   npm run key:new -- [user_id] [label] [--remote] [--apply]
 *
 * - 原始 key 只會在終端機印出這一次，請立即保存；資料庫只存 SHA-256。
 * - 印出把使用者與 key_hash 寫進 D1 的 wrangler d1 execute 指令（預設 --local）。
 * - 加上 --apply 則直接執行該指令，不必再手動複製貼上。
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

const args = process.argv.slice(2);
const remote = args.includes("--remote");
const apply = args.includes("--apply");
const positional = args.filter((a) => !a.startsWith("--"));
const userId = positional[0] || "owner";
const label = positional[1] || "default";

if (!/^[A-Za-z0-9_.@-]{1,64}$/.test(userId)) {
  console.error("user_id 只能包含英數字與 _ . @ -，長度 1–64");
  process.exit(1);
}

const sqlString = (s) => `'${String(s).replaceAll("'", "''")}'`;

const key = `msk_${randomBytes(32).toString("base64url")}`;
const hash = createHash("sha256").update(key).digest("hex");

const sql =
  `INSERT OR IGNORE INTO users (id) VALUES (${sqlString(userId)}); ` +
  `INSERT INTO api_keys (user_id, key_hash, label) VALUES (${sqlString(userId)}, '${hash}', ${sqlString(label)});`;

const target = remote ? "--remote" : "--local";

console.log("");
console.log("=== 新的 API key（只會顯示這一次，請妥善保存）===");
console.log(key);
console.log("");
console.log(`使用者：${userId}　標籤：${label}`);
console.log(`SHA-256：${hash}`);
console.log("");
if (apply) {
  console.log(`寫入 D1（${target}）…`);
  const r = spawnSync("npx", ["wrangler", "d1", "execute", "milestones-mcp", target, "--command", sql], {
    stdio: "inherit",
  });
  if (r.status !== 0) {
    console.error("寫入失敗；請確認已執行 migrations，或改用下面印出的指令手動寫入。");
    console.log(`npx wrangler d1 execute milestones-mcp ${target} --command "${sql.replaceAll('"', '\\"')}"`);
    process.exit(r.status ?? 1);
  }
  console.log("已寫入。");
} else {
  console.log("寫入 D1（或加上 --apply 自動執行）：");
  console.log(`npx wrangler d1 execute milestones-mcp ${target} --command "${sql.replaceAll('"', '\\"')}"`);
}
console.log("");
console.log("撤銷此 key：");
console.log(
  `npx wrangler d1 execute milestones-mcp ${target} --command "UPDATE api_keys SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key_hash = '${hash}';"`,
);
console.log("");
