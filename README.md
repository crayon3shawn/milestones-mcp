# milestones-mcp

倒數、正數累計與里程碑清單的 MCP App，架在 Cloudflare Workers + D1 上。

- **倒數（countdown）**：計算距離未來日期還剩幾天、幾小時、幾分、幾秒，例如「HR 駕照直考 2027-08-08」
- **正數累計（countup）**：計算從過去某天到現在已經過了多久，例如「來澳洲」已過 1 年 6 個月 · 3 天
- **自動（auto）**：日期在未來時顯示倒數，到期後自動轉成正數累計
- **釘選主項目**：每個使用者最多一個，顯示在小工具最上方（超大黃色天數 + 即時跳動的時分秒）
- **里程碑清單**：每個項目可以掛子步驟，顯示「2/4 完成」並可直接勾選
- **分類與封存**：例如「簽證」「證照」「生活」「補助」；封存的項目預設不顯示

## 架構

- Cloudflare Workers + D1（SQLite），**無狀態** Streamable HTTP MCP server
  - `@modelcontextprotocol/sdk` 的 `WebStandardStreamableHTTPServerTransport`（`sessionIdGenerator: undefined`、`enableJsonResponse: true`），每個請求都建立新的 `McpServer` + transport
  - 路由：`/mcp`（GET / POST / DELETE）、`/health` 與 `/` 回傳 `{ ok, name, version, mcp }`，其他路徑 404；含 CORS 標頭，`OPTIONS` 回 204
- 驗證：`Authorization: Bearer <key>` 或 `x-api-key: <key>`
  - key 先做 SHA-256，到 D1 `api_keys` 查詢未撤銷（`revoked_at IS NULL`）的 `key_hash`，並更新 `last_used_at`
  - 可選的 `API_KEY` Workers secret 作為單人模式 fallback，對應 `SINGLE_USER_ID`（首次使用會自動建立該使用者）
  - 比較使用 constant-time
- MCP App：`ui://milestones/app.html`（`text/html;profile=mcp-app`），直接在 SDK 上實作 MCP Apps extension，HTML 完全自包含、無外部 CDN
- 所有查詢都以已驗證的 `user_id` 隔離資料，子步驟也會確認屬於該使用者；SQL 一律使用 bind 參數

```
src/
  index.ts    Worker 入口、路由、CORS、驗證後建立 MCP server
  auth.ts     API key 驗證（SHA-256、constant-time、secret fallback）
  server.ts   MCP 工具、zod 輸入驗證、ui:// 資源
  db.ts       D1 資料存取（使用者隔離、釘選交易）
  time.ts     倒數／正數累計／日曆月計算（IANA 時區）
  ui.ts       互動卡片 HTML（ui://milestones/app.html）
migrations/   D1 schema
scripts/      create-api-key.mjs
test/         單元與端對端測試（node:test + node:sqlite 模擬 D1）
```

## 日期與時區規則

- 日期以 `YYYY-MM-DD` 儲存，可選時間 `HH:MM`；沒給時間時以當天 00:00 計
- 時區預設 `Australia/Brisbane`（UTC+10，無日光節約）。可在 `wrangler.toml` 的 `DEFAULT_TIMEZONE` 改預設值，或在每個項目的 `timezone` 欄位指定 IANA 時區（例如 `Asia/Taipei`）
- 「X 年 Y 個月」採**日曆月**計算，月底會夾到該月最後一天（1/31 + 1 個月 = 2/28，閏年為 2/29），不是天數除以 365
- 倒數的「天」是剩餘總時長換算的完整天數，其餘顯示為「HH 小時 MM 分 SS 秒」
- `countdown` 模式過了目標時間會標示「已到期」；`auto` 模式則轉為正數累計

## 本機開發

需要 Node.js 22.18 以上。

```bash
npm install

# 建立本機 D1 並套用 migration（資料存在 .wrangler/，不會碰到正式環境）
npm run db:migrate:local

# 產生本機用的 API key，並執行輸出中的 `wrangler d1 execute ... --local` 指令寫入 D1
npm run key:new -- owner local-dev

# 啟動
npm run dev        # http://localhost:8787/mcp
```

也可以改用單人模式：把 `.dev.vars.example` 複製成 `.dev.vars` 並設定 `API_KEY`（`.dev.vars` 已被 git 忽略）。

快速測試：

```bash
curl http://localhost:8787/health

curl http://localhost:8787/mcp \
  -H "Authorization: Bearer <你的 key>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_milestones","arguments":{}}}'
```

### 測試與檢查

```bash
npm test              # node:test，使用 node:sqlite 執行真實 migration 模擬 D1
npm run typecheck     # tsc --noEmit
npm run deploy:dry    # wrangler deploy --dry-run（只打包，不上傳）
```

## 建立 API key

```bash
npm run key:new -- <user_id> [標籤] [--remote]
```

- 原始 key（`msk_...`）**只會印出這一次**，請立即保存；資料庫只存 SHA-256
- 輸出會附上寫入 D1 的 `wrangler d1 execute` 指令（含 `INSERT OR IGNORE INTO users`），以及撤銷用的指令
- 加上 `--remote` 時指令會改成對正式 D1 執行

## 部署到 Cloudflare

> 以下步驟需要你自己的 Cloudflare 帳號，本 repo 不含任何密鑰。

1. 登入：`npx wrangler login`
2. 建立 D1：`npx wrangler d1 create milestones-mcp`，把輸出的 `database_id` 填進 `wrangler.toml`（取代 `00000000-0000-0000-0000-000000000000`）
3. 套用 migration：`npm run db:migrate:remote`
4. 建立 API key：`npm run key:new -- owner my-laptop --remote`，執行輸出的 `wrangler d1 execute ... --remote` 指令
5. （可選）單人模式 fallback：`npx wrangler secret put API_KEY`
6. 部署：`npm run deploy`
7. 確認：`curl https://milestones-mcp.<你的子網域>.workers.dev/health`
8. 在 MCP 客戶端新增遠端 server：URL 填 `https://milestones-mcp.<你的子網域>.workers.dev/mcp`，標頭 `Authorization: Bearer <key>`

之後若新增 migration 檔案，部署前再執行一次 `npm run db:migrate:remote`。

## MCP 工具

| 工具 | 說明 | 主要參數 |
| --- | --- | --- |
| `list_milestones` | 列出項目，回傳互動卡片 + structuredContent（計算好的模式、剩餘／已過時間、步驟與進度）；`pinned_only: true` 只回傳釘選項目（精簡卡片） | `include_archived?`、`category?`、`pinned_only?`（預設 `false`） |
| `create_milestone` | 新增項目 | `title`、`target_date`、`target_time?`、`mode?`（預設 `auto`）、`timezone?`、`note?`、`category?`、`pinned?` |
| `update_milestone` | 更新欄位、釘選／取消釘選、封存／取消封存；`target_time`／`note`／`category` 傳 `null` 或空字串可清除 | `id` + 任意欄位、`pinned?`、`archived?` |
| `delete_milestone` | 刪除項目與其所有步驟 | `id` |
| `add_milestone_step` | 新增里程碑步驟 | `milestone_id`、`title`、`due_date?`、`sort_order?`、`done?` |
| `toggle_milestone_step` | 切換步驟完成狀態（指定 `done` 則直接設定） | `step_id`、`done?` |
| `delete_milestone_step` | 刪除步驟 | `step_id` |

- 所有輸入都用 zod 驗證，錯誤會回傳 `isError: true` 並附上中文說明
- 釘選新項目時會在同一個 D1 batch 交易中取消原本的釘選；資料表另有 `(user_id) WHERE pinned = 1` 的 partial unique index 保證唯一
- 封存釘選中的項目會一併取消釘選；釘選已封存的項目會同時取消封存

### 精簡模式（`pinned_only`）

使用者只想看主倒數時，呼叫 `list_milestones` 並傳 `pinned_only: true`：

- 只回傳目前釘選（且未封存）的那一筆，`structuredContent` 會多帶 `pinned_only: true` 與 `total_count`（完整清單的項目數），`count` 為 0 或 1；此模式忽略 `include_archived` 與 `category`
- 尚未釘選任何項目時，`milestones` 為空陣列，文字內容為「尚未釘選任何項目」的提示，不會列出整串清單
- 互動卡片只顯示釘選的大倒數／正數累計（含里程碑進度條）與「展開全部」按鈕；未釘選時顯示精簡提示與「查看全部」按鈕；完整列表上方也有「只看主倒數」可切回精簡模式

### `list_milestones` 的 structuredContent

```jsonc
{
  "now_ms": 1798155373153,
  "default_timezone": "Australia/Brisbane",
  "categories": ["生活", "簽證", "證照"],
  "pinned_id": 1,
  "count": 3,
  "milestones": [
    {
      "id": 1, "title": "HR 駕照直考", "target_date": "2027-08-08", "target_time": null,
      "mode": "auto", "timezone": "Australia/Brisbane", "note": "第一次考", "category": "證照",
      "pinned": true, "archived": false,
      "status": {
        "effective_mode": "countdown", "expired": false,
        "target_epoch_ms": 1818079200000, "target_iso": "2027-08-07T14:00:00.000Z",
        "date_text": "2027 年 8 月 8 日（週日）",
        "remaining": { "days": 225, "hours": 14, "minutes": 23, "seconds": 46, "hms_text": "14 小時 23 分 46 秒", "clock": "14:23:46", "total_ms": 19491826000 },
        "elapsed": null,
        "summary": "還有 225 天 14 小時 23 分 46 秒"
      },
      "steps": [{ "id": 1, "milestone_id": 1, "title": "預約考試", "done": true, "due_date": null, "sort_order": 0 }],
      "progress": { "done": 2, "total": 4, "text": "2/4 完成" }
    }
  ]
}
```

正數累計項目的 `status.elapsed` 會包含 `years`、`months`、`days`、`total_days` 與 `ymd_text`（例如「1 年 6 個月 · 3 天」）。

## 互動卡片（ui://milestones/app.html）

- 深色風格：背景 `#0f1115`、卡片 `#181b22`、招牌黃 `#f5c518`
- 頂部置中顯示釘選主項目：「📌 小工具顯示中」、標題、超大黃色天數、每秒跳動的「HH 小時 MM 分 SS 秒」（正數累計則為「X 年 Y 個月 · Z 天」）、日期（含星期）與備註
- 「全部倒數」清單：可直接新增、編輯、釘選、封存、刪除（刪除需再按一次確認），以及勾選／新增／刪除里程碑步驟；操作後自動重新整理
- 正數累計項目有青綠色左側邊條、「↑ 正數累計」標籤與「已過」字樣
- 與 host 的溝通：`ui/initialize` → `ui/notifications/initialized`、接收 `ui/notifications/tool-result`、用 `tools/call` 呼叫工具、用 `ui/notifications/size-changed` 回報高度
