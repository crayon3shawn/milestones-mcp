# Milestones MCP App

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE) [![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020.svg?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/) [![Tests: 67 passing](https://img.shields.io/badge/Tests-67%20passing-brightgreen.svg)](#tests)

A remote **MCP server + interactive MCP App** for tracking countdowns, count-ups and milestone checklists, running on **Cloudflare Workers + D1**.

Ask your AI assistant *"how many days until my exam?"* and it renders a live card: a giant day counter with a ticking `HH:MM:SS` clock, plus a list of every milestone with checkable sub-steps.

> **繁體中文摘要：** 這是一個架在 Cloudflare Workers + D1 上的 MCP App，可管理倒數（countdown）、正數累計（countup）與里程碑子步驟，並在支援 MCP Apps 的客戶端中顯示互動卡片。介面文字與工具錯誤訊息目前為繁體中文。

![Milestones MCP Demo](docs/demo.png)

## Features

- **Countdown** – time remaining until a future date (days + live `HH:MM:SS`).
- **Count-up** – time elapsed since a past date, in calendar years / months / days.
- **Auto mode** – counts down, then switches to count-up once the date passes.
- **Pinned item** – one per user, shown as the hero of the card.
- **Milestone steps** – sub-tasks per item with `2/4 done` progress, toggleable from the card.
- **Categories & archive** – group items; archived items are hidden by default.
- **Compact mode** – `pinned_only: true` returns just the pinned hero card.
- **Time-zone aware** – IANA time zones per item (default `Australia/Brisbane`, configurable).

## Architecture

```
MCP client ──HTTPS (Streamable HTTP, JSON responses)──▶ Cloudflare Worker ──▶ D1 (SQLite)
              Authorization: Bearer <key>                  │
                                                           └─ ui://milestones/app.html (MCP App)
```

- **Stateless MCP over Streamable HTTP** – `@modelcontextprotocol/sdk`'s `WebStandardStreamableHTTPServerTransport` (`sessionIdGenerator: undefined`, `enableJsonResponse: true`); a fresh `McpServer` per request.
- **Routes** – `/mcp` (GET/POST/DELETE), `/health` and `/` (status JSON), CORS enabled.
- **Auth** – `Authorization: Bearer <key>` or `x-api-key`. Keys are stored only as SHA-256 hashes in D1 (`api_keys`), compared in constant time, revocable. Optional `API_KEY` Worker secret for single-user mode.
- **Multi-tenant isolation** – every query is scoped by the authenticated `user_id`; all SQL uses bind parameters.
- **MCP App UI** – a self-contained HTML resource (`text/html;profile=mcp-app`, no external CDN) that talks to the host via `ui/initialize`, `ui/notifications/tool-result` and `tools/call`.

```
src/
  index.ts    Worker entry: routing, CORS, auth, MCP server per request
  auth.ts     API key verification (SHA-256, constant-time, secret fallback)
  server.ts   MCP tools, zod validation, ui:// resource
  db.ts       D1 data access (user isolation, transactional pinning)
  time.ts     Countdown / count-up / calendar-month math (IANA time zones)
  ui.ts       Interactive card HTML
migrations/   D1 schema
scripts/      create-api-key.mjs
test/         Unit + end-to-end tests (node:test, node:sqlite as a D1 stand-in)
```

## MCP tools

| Tool | Description | Key params |
| --- | --- | --- |
| `list_milestones` | List items as an interactive card + `structuredContent` (computed mode, remaining/elapsed time, steps, progress) | `include_archived?`, `category?`, `pinned_only?` (default `false`) |
| `create_milestone` | Create an item | `title`, `target_date` (`YYYY-MM-DD`), `target_time?` (`HH:MM`), `mode?` (`auto`\|`countdown`\|`countup`), `timezone?`, `note?`, `category?`, `pinned?` |
| `update_milestone` | Update fields, pin/unpin, archive/unarchive (`null` clears optional fields) | `id`, any field, `pinned?`, `archived?` |
| `delete_milestone` | Delete an item and its steps | `id` |
| `add_milestone_step` | Add a sub-step | `milestone_id`, `title`, `due_date?`, `sort_order?`, `done?` |
| `toggle_milestone_step` | Toggle (or set) a step's done state | `step_id`, `done?` |
| `delete_milestone_step` | Delete a step | `step_id` |

**`pinned_only` compact mode:** returns only the pinned, non-archived item (`count` 0 or 1) plus `pinned_only: true` and `total_count`; `include_archived`/`category` are ignored. The card shows just the hero counter with an "expand all" button.

Pinning is enforced by a D1 batch transaction and a partial unique index on `(user_id) WHERE pinned = 1`.

## Quick start

Requires **Node.js ≥ 22.18**.

### Local

```bash
npm install
npm run db:migrate:local            # local D1 in .wrangler/
npm run key:new -- owner local-dev  # prints a key + the wrangler command to insert its hash
npm run dev                         # http://localhost:8787/mcp
```

Or use single-user mode: `cp .dev.vars.example .dev.vars` and set `API_KEY`.

```bash
curl http://localhost:8787/mcp \
  -H "Authorization: Bearer <key>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_milestones","arguments":{}}}'
```

### Deploy to Cloudflare

1. `npx wrangler login`
2. `npx wrangler d1 create milestones-mcp` and put the returned `database_id` in `wrangler.toml` (see `wrangler.example.toml` for a clean template).
3. `npm run db:migrate:remote`
4. `npm run key:new -- owner my-laptop --remote` and run the printed `wrangler d1 execute ... --remote` command. The raw key (`msk_...`) is shown **once**.
5. *(Optional)* `npx wrangler secret put API_KEY` for single-user mode.
6. `npm run deploy`
7. Add a remote MCP server in your client: `https://milestones-mcp.<subdomain>.workers.dev/mcp` with header `Authorization: Bearer <key>`.

### Tests

```bash
npm test             # node:test against real migrations on node:sqlite
npm run typecheck
npm run deploy:dry   # bundle only, no upload
```

## Date & time rules

- Dates stored as `YYYY-MM-DD`, optional `HH:MM` (defaults to 00:00) in the item's time zone.
- "X years Y months" uses **calendar months**, clamping month-ends (Jan 31 + 1 month = Feb 28/29).
- `countdown` items show "expired" after the target; `auto` items flip to count-up.

## License

Licensed under [MITNC-1.1 (MIT + No Capture)](LICENSE), a source-available license
(not OSI-approved open source). See the [official MITNC-1.1 text](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE).
