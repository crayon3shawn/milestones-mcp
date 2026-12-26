# Milestones MCP App

[![CI](https://github.com/crayon3shawn/milestones-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/crayon3shawn/milestones-mcp/actions/workflows/ci.yml) [![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](LICENSE) [![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020.svg?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/) [![Works with Grok](https://img.shields.io/badge/Works%20with-Grok-000000.svg)](#use-it-with-grok)

A remote **MCP server + interactive MCP App** for countdowns, count-ups and milestone checklists, running on **Cloudflare Workers + D1** — with a ready-to-run **Grok agent**.

Ask *"how many days until my half marathon?"* and the assistant answers from live data. In an MCP Apps-capable client it also renders a card with a giant day counter, a ticking `HH:MM:SS` clock and checkable milestone steps.

> **繁體中文摘要：** 架在 Cloudflare Workers + D1 上的 MCP server 與 MCP App，管理倒數、正數累計與里程碑子步驟，並附 Grok（xAI）agent 範例。卡片介面支援英文與繁體中文（依客戶端語系自動切換）。

![Milestones MCP card (synthetic sample data)](docs/demo.png)

## Why

Countdowns are a tiny problem, but a good test bed for what a modern MCP server should look like:

- **Stateless Streamable HTTP on the edge**: one Worker, no sessions, D1 for storage, deployable on the free tier.
- **MCP Apps (`ui://`)**: the tool result is a real interactive UI, not just text. The card calls tools back through the host.
- **Model-agnostic**: the same server works from Grok (remote MCP or function calling), Claude and any other MCP client.
- **Production habits at small scale**: hashed, revocable API keys, per-user isolation, bind-only SQL, sanitized errors, CI.

## Features

- **Countdown**: time left until a future date (days + live `HH:MM:SS`).
- **Count-up**: time since a past date, in calendar years / months / days.
- **Auto mode**: counts down, then switches to count-up once the date passes.
- **Pinned item**: one per user, shown as the hero of the card; `pinned_only: true` returns just that item.
- **Milestone steps**: sub-tasks with `2/4 done` progress, toggleable from the card.
- **Categories & archive**: archived items are hidden by default.
- **Time-zone aware**: an IANA zone per item (default `UTC`, set `DEFAULT_TIMEZONE`).
- **i18n card**: English and 繁體中文, picked from the host's `hostContext.locale` (falls back to the browser language).

## Use it with Grok

Two ways to let Grok drive the server. Both use xAI's Responses API, and both are in [`src/grok.ts`](src/grok.ts) with tests in [`test/grok.test.ts`](test/grok.test.ts).

### 1. Local bridge (works against `npm run dev`)

The example connects to the MCP server, passes its tools to Grok as function tools, and runs each call Grok makes:

```bash
npm run dev    # in another terminal
XAI_API_KEY=xai-... MILESTONES_API_KEY=msk_... \
  npm run grok -- "Add my half marathon on 2027-04-18 at 06:30, pin it, and tell me how long is left"
```

```
→ create_milestone {"title":"Half marathon","target_date":"2027-04-18","target_time":"06:30","pinned":true}
→ list_milestones {"pinned_only":true}
Your half marathon is pinned — 112 days and about 18 hours to go.
```

*(Illustrative output. Grok's wording will vary.)*

### 2. Remote MCP (Grok calls your deployed Worker directly)

```bash
XAI_API_KEY=xai-... MILESTONES_API_KEY=msk_... \
MILESTONES_MCP_URL=https://milestones-mcp.<subdomain>.workers.dev/mcp \
  npm run grok -- --remote "What is my pinned countdown?"
```

Under the hood that is a single request:

```jsonc
POST https://api.grok.com/v1/responses
{
  "model": "grok-4.7",
  "input": [{ "role": "user", "content": "What is my pinned countdown?" }],
  "tools": [{
    "type": "mcp",
    "server_url": "https://milestones-mcp.<subdomain>.workers.dev/mcp",
    "server_label": "milestones",
    "authorization": "msk_..."
  }]
}
```

`GROK_MODEL` and `XAI_BASE_URL` override the defaults (`grok-4.7`, `https://api.grok.com/v1`). The server accepts the key as `Bearer <key>`, as a bare token, or in `x-api-key`.

## Architecture

```
MCP client / Grok ──HTTPS (Streamable HTTP, JSON responses)──▶ Cloudflare Worker ──▶ D1 (SQLite)
                     Authorization: Bearer <key>                 │
                                                                 └─ ui://milestones/app.html (MCP App)
```

- **Stateless MCP**: `WebStandardStreamableHTTPServerTransport` (`sessionIdGenerator: undefined`, `enableJsonResponse: true`) and a fresh `McpServer` per request.
- **Routes**: `/mcp` (GET/POST/DELETE), `/health` and `/` (status JSON), CORS enabled. CORS is `*` because auth is a bearer header, never a cookie.
- **Auth**: keys are stored only as SHA-256 hashes in D1 (`api_keys`), are revocable, and `last_used_at` is written at most every 5 minutes. An optional `API_KEY` secret enables single-user mode.
- **Isolation**: every query is scoped by the authenticated `user_id`, and all SQL uses bind parameters.
- **Errors**: validation and not-found errors are returned verbatim. Anything else is logged and replaced with a generic message, so D1 internals never reach the client.
- **MCP App UI**: a self-contained HTML resource (`text/html;profile=mcp-app`, no external CDN or network) that talks to the host via `ui/initialize`, `ui/notifications/tool-result` and `tools/call`. It runs inside the host's sandboxed iframe, accepts messages only from `window.parent` and makes no network requests of its own.

```
src/
  index.ts    Worker entry: routing, CORS, auth, MCP server per request
  auth.ts     API key verification (SHA-256, throttled last_used_at, secret fallback)
  server.ts   MCP tools, zod validation, sanitized errors, ui:// resource
  db.ts       D1 data access (user isolation, transactional pinning)
  time.ts     Countdown / count-up / calendar-month math (IANA time zones)
  ui.ts       Interactive card (en / zh-TW)
  grok.ts     Grok helpers: tool conversion, function-calling loop, remote MCP request
examples/     grok-agent.ts
migrations/   D1 schema
scripts/      create-api-key.mjs
test/         node:test, using node:sqlite as a D1 stand-in with the real migrations
```

## MCP tools

| Tool | Description | Key params |
| --- | --- | --- |
| `list_milestones` | List items as an interactive card + `structuredContent` (computed mode, time left/elapsed, steps, progress) | `include_archived?`, `category?`, `pinned_only?` |
| `create_milestone` | Create an item | `title`, `target_date` (`YYYY-MM-DD`), `target_time?` (`HH:MM`), `mode?` (`auto`\|`countdown`\|`countup`), `timezone?`, `note?`, `category?`, `pinned?` |
| `update_milestone` | Update fields, pin/unpin, archive/unarchive (`null` clears optional fields) | `id`, any field, `pinned?`, `archived?` |
| `delete_milestone` | Delete an item and its steps | `id` |
| `add_milestone_step` | Add a sub-step | `milestone_id`, `title`, `due_date?`, `sort_order?`, `done?` |
| `toggle_milestone_step` | Toggle (or set) a step's done state | `step_id`, `done?` |
| `delete_milestone_step` | Delete a step | `step_id` |

Pinning is enforced by a D1 batch transaction plus a partial unique index on `(user_id) WHERE pinned = 1`.

## Quick start

Requires **Node.js ≥ 22.18** (see `.nvmrc`).

### Local (about 1 minute)

```bash
npm install
npm run setup:local   # applies migrations to local D1 and creates + stores an API key (printed once)
npm run dev           # http://localhost:8787/mcp
```

Prefer not to touch the database? `cp .dev.vars.example .dev.vars`, set `API_KEY`, and use that as your key.

```bash
curl http://localhost:8787/mcp \
  -H "Authorization: Bearer <key>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_milestones","arguments":{}}}'
```

### Deploy to Cloudflare

1. `npx wrangler login`
2. `npx wrangler d1 create milestones-mcp`, then replace the placeholder `database_id` in `wrangler.toml`.
3. `npm run db:migrate:remote`
4. `npm run key:new -- owner my-laptop --remote --apply` (the raw `msk_...` key is shown **once**).
5. *(Optional)* set `DEFAULT_TIMEZONE` in `wrangler.toml`, or run `npx wrangler secret put API_KEY` for single-user mode.
6. `npm run deploy`
7. Add the remote MCP server `https://milestones-mcp.<subdomain>.workers.dev/mcp` to your client with the header `Authorization: Bearer <key>`, or use it from Grok as shown above.

To revoke a key, run the `UPDATE api_keys SET revoked_at …` command that `key:new` prints.

### Checks

```bash
npm run check        # typecheck + Biome lint + tests (what CI runs)
npm run deploy:dry   # bundle only, no upload
```

## Date & time rules

- Dates are stored as `YYYY-MM-DD` with an optional `HH:MM` (defaults to 00:00), in the item's time zone.
- "X years Y months" uses **calendar months** and clamps month-ends (Jan 31 + 1 month = Feb 28/29).
- `countdown` items show "expired" after the target; `auto` items flip to count-up.

## License

Licensed under [MITNC-1.1 (MIT + No Capture)](LICENSE). This is a **source-available** license, not OSI-approved open source. See the [official MITNC-1.1 text](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE).
