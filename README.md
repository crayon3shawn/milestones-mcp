# Milestones MCP App

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE) [![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020.svg?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/) [![Tests: 74 passing](https://img.shields.io/badge/Tests-74%20passing-brightgreen.svg)](#tests)

A remote **MCP server + interactive MCP App** for tracking **D-Day** dates, running on **Cloudflare Workers + D1**.

Every item is a single date node: future dates are **countdowns** (`D-78`), today is **`D-Day`**, and once the date passes the item automatically becomes a **milestone** (`D+12`). Ask your AI assistant *"how many days until my exam?"* and it renders a live English card with a giant `D-N` label, a ticking remaining-time clock, and a list of all your D-Days.

![Milestones MCP Demo](docs/demo.png)

## Features

- **D-Day model** – one uniform item type: `D-N` before the date, `D-Day` on the day, `D+N` after (no modes to choose).
- **Calendar-accurate** – the day count is the calendar-date difference in the item's own time zone, not `floor(ms / 86400000)`.
- **Live card** – countdowns tick (`5d 14:38:11 left`); milestones show elapsed calendar time (`1 year 6 months · 3 days ago`).
- **Pinned item** – one per user, shown as the hero of the card.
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
  time.ts     D-Day / calendar-date math (IANA time zones)
  ui.ts       Interactive card HTML (English; live status mirrors time.ts)
migrations/   D1 schema
scripts/      create-api-key.mjs
test/         Unit + end-to-end tests (node:test, node:sqlite as a D1 stand-in)
```

## MCP tools

| Tool | Description | Key params |
| --- | --- | --- |
| `list_milestones` | List items as an interactive card + `structuredContent` (`phase`, `day_delta`, `dday_label`, remaining/elapsed time) | `include_archived?`, `category?`, `pinned_only?` (default `false`) |
| `create_milestone` | Create a D-Day item | `title`, `target_date` (`YYYY-MM-DD`), `target_time?` (`HH:MM`), `timezone?`, `note?`, `category?`, `pinned?` |
| `update_milestone` | Update fields, pin/unpin, archive/unarchive (`null` clears optional fields) | `id`, any field, `pinned?`, `archived?` |
| `delete_milestone` | Permanently delete an item | `id` |

Each item's `status` contains:

| Field | Meaning |
| --- | --- |
| `day_delta` | Signed calendar-date difference `target_date − today` in the item's time zone: **positive = future**, `0` = today, **negative = past** |
| `dday_label` | `D-78`, `D-Day` or `D+12` |
| `phase` | `countdown` (future), `today`, or `milestone` (past) |
| `remaining` / `elapsed` | Live time left until the target instant (countdowns) / calendar years-months-days since the date (milestones) |

**`pinned_only` compact mode:** returns only the pinned, non-archived item (`count` 0 or 1) plus `pinned_only: true` and `total_count`; `include_archived`/`category` are ignored. The card shows just the hero counter with a "Show all" button.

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
3. `npm run db:migrate:remote` *(fresh install; see "Upgrading" below for existing databases)*
4. `npm run key:new -- owner my-laptop --remote` and run the printed `wrangler d1 execute ... --remote` command. The raw key (`msk_...`) is shown **once**.
5. *(Optional)* `npx wrangler secret put API_KEY` for single-user mode.
6. `npm run deploy`
7. Add a remote MCP server in your client: `https://milestones-mcp.<subdomain>.workers.dev/mcp` with header `Authorization: Bearer <key>`.

### Upgrading from the steps version (migration `0002_drop_steps.sql`)

The steps/checklist feature has been removed and `0002_drop_steps.sql` drops the `milestone_steps` table. Order matters:

1. **Deploy the Worker first** (`npm run deploy`) so no running code reads `milestone_steps` anymore.
2. **Then** apply the migration: `npm run db:migrate:remote`.

The `milestones` table is not rebuilt; its legacy `mode` column is kept but ignored.

### Tests

```bash
npm test             # node:test against real migrations on node:sqlite (also runs in GitHub Actions CI)
npm run typecheck
npm run deploy:dry   # bundle only, no upload
```

## Date & time rules

- Dates stored as `YYYY-MM-DD`, optional `HH:MM` (defaults to 00:00) in the item's time zone.
- `day_delta` compares **calendar dates** in the item's time zone, so the label flips exactly at local midnight and DST days count as one day.
- "X years Y months" uses **calendar months**, clamping month-ends (Jan 31 + 1 month = Feb 28/29).
- The card's live calculation (`src/ui.ts`) mirrors `src/time.ts`; a parity test (`test/ui.test.ts`) keeps them in sync.

## License

Licensed under [MITNC-1.1 (MIT + No Capture)](LICENSE), a source-available license
(not OSI-approved open source). See the [official MITNC-1.1 text](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE).
