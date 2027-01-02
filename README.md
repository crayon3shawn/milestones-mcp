# Day Count MCP App

[![CI](https://github.com/crayon3shawn/day-count-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/crayon3shawn/day-count-mcp/actions/workflows/ci.yml) [![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](LICENSE) [![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020.svg?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/) [![Tests: 94 passing](https://img.shields.io/badge/Tests-94%20passing-brightgreen.svg)](#checks) [![Works with Grok](https://img.shields.io/badge/Works%20with-Grok-000000.svg)](#use-it-with-grok)

A remote **MCP server + interactive MCP App** that counts days, running on **Cloudflare Workers + D1**, with a ready-to-run **Grok agent**.

Each item is one date. Before it you see how many days are left, on the day it says **Today**, and afterwards it shows which day it is, with the date itself as **Day 1**. Ask *"how many days have I been in Australia?"* and the assistant answers from live data. In an MCP Apps-capable client it also renders a card with a calendar page per item.

It is a record of days, not a reminder or task tool. The terms are defined in [`CONTEXT.md`](CONTEXT.md).

> **繁體中文摘要：** 架在 Cloudflare Workers + D1 上的 MCP server 與 MCP App，用來記錄天數：日期之前顯示「還有幾天」，當天顯示「今日」，之後顯示「第幾天」（當天算第 1 天），並附 Grok（xAI）agent 範例。畫面支援英文和繁體中文，依語系自動切換。

![Day Count dashboard (synthetic sample data)](docs/dashboard.png)

## Why

Countdowns are a tiny problem, but a good test bed for what a modern MCP server should look like:

- **Stateless Streamable HTTP on the edge**: one Worker, no sessions, D1 for storage, deployable on the free tier.
- **MCP Apps (`ui://`)**: the tool result is a real interactive UI, not just text. The card calls tools back through the host.
- **Model-agnostic**: the same server works from Grok (remote MCP or function calling), Claude and any other MCP client.
- **Production habits at small scale**: hashed, revocable API keys, per-user isolation, bind-only SQL, sanitized errors, CI.

## Features

- **One model**: `35 days left` before the date, `Today` on the day, `Day 2` the day after. An item moves between them by itself.
- **Calendar-accurate**: the count is the calendar-date difference in the item's own time zone, not `floor(ms / 86400000)`, so it changes exactly at local midnight.
- **Chat card**: an overview (the pinned item and up to 3 others), only the items you asked about, or the item the assistant has just added, updated or deleted. Every item is a calendar page; a button (or `card_style: "flip"`) turns the first one into a flip clock. An edit button changes an item's name, date, note and pinned state; everything else goes through the tools. It links to `/dashboard`.
- **Web dashboard** (`GET /dashboard`, read-only): every item, details and notes on click, a light/dark switch, and archived items on request. Protected by Cloudflare Access (see below).
- **Pinned item**: one per user, shown first, and as a flip clock on the dashboard; `pinned_only: true` returns just that item.
- **Categories & archive**: optional labels; archived items are hidden by default.
- **Time-zone aware**: an IANA zone per item (default `UTC`, set `DEFAULT_TIMEZONE`).
- **English and 繁體中文**: the card follows the host's `hostContext.locale`, the dashboard the browser language.

## Use it with Grok

Two ways to let Grok drive the server. Both use xAI's Responses API, and both are in [`src/grok.ts`](src/grok.ts) with tests in [`test/grok.test.ts`](test/grok.test.ts).

### 1. Local bridge (works against `npm run dev`)

The example connects to the MCP server, passes its tools to Grok as function tools, and runs each call Grok makes:

```bash
npm run dev    # in another terminal
XAI_API_KEY=xai-... DAY_COUNT_API_KEY=dck_... \
  npm run grok -- "Add my half marathon on 2027-04-18, pin it, and tell me how long is left"
```

```
→ create_day_count {"title":"Half marathon","date":"2027-04-18","pinned":true}
→ list_day_counts {"pinned_only":true}
Your half marathon is pinned — 106 days to go.
```

*(Illustrative output. Grok's wording will vary.)*

### 2. Remote MCP (Grok calls your deployed Worker directly)

```bash
XAI_API_KEY=xai-... DAY_COUNT_API_KEY=dck_... \
DAY_COUNT_MCP_URL=https://day-count-mcp.<subdomain>.workers.dev/mcp \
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
    "server_url": "https://day-count-mcp.<subdomain>.workers.dev/mcp",
    "server_label": "day_count",
    "authorization": "dck_..."
  }]
}
```

`GROK_MODEL` and `XAI_BASE_URL` override the defaults (`grok-4.7`, `https://api.grok.com/v1`). The server accepts the key as `Bearer <key>`, as a bare token, or in `x-api-key`.

## Architecture

```
MCP client / Grok ──HTTPS (Streamable HTTP, JSON responses)──▶ Cloudflare Worker ──▶ D1 (SQLite)
                     Authorization: Bearer <key>                 │
                                                                 └─ ui://day-count/app.html (MCP App)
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
  time.ts     Calendar-date math (IANA time zones)
  ui.ts       Chat card
  ui-shared.ts Styles, wording and browser-side day math shared by the card and dashboard
  dashboard.ts Read-only web dashboard page + /dashboard/api/day-counts data
  access.ts   Cloudflare Access JWT verification (fail closed)
  grok.ts     Grok helpers: tool conversion, function-calling loop, remote MCP request
examples/     grok-agent.ts
migrations/   D1 schema
scripts/      create-api-key.mjs
test/         node:test, using node:sqlite as a D1 stand-in with the real migrations
```

## MCP tools

| Tool | Description | Key params |
| --- | --- | --- |
| `list_day_counts` | List items as an interactive card + `structuredContent` | `query?` (part of a title), `ids?`, `category?`, `include_archived?`, `pinned_only?` (default `false`), `card_style?` (`calendar` \| `flip`) |
| `create_day_count` | Create an item | `title`, `date` (`YYYY-MM-DD`), `timezone?`, `note?`, `category?`, `pinned?` |
| `update_day_count` | Update fields, pin/unpin, archive/unarchive (`null` clears `note` or `category`) | `id`, any field, `pinned?`, `archived?` |
| `delete_day_count` | Permanently delete an item | `id` |

Each item's `status` contains:

| Field | Meaning |
| --- | --- |
| `phase` | `countdown` (before the date), `today`, or `day_n` (after it) |
| `count` | Days left, `0` today, or N of "Day N" |
| `label` | `35 days left`, `Today` or `Day 551` |
| `today` / `date_text` | Today's date in the item's time zone / the item's date, formatted |

**`pinned_only` compact mode:** returns only the pinned, non-archived item (`count` 0 or 1) plus `pinned_only: true` and `total_count`; all other filters are ignored.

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
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_day_counts","arguments":{}}}'
```

### Deploy to Cloudflare

1. `npx wrangler login`
2. `npx wrangler d1 create day-count-mcp`, then replace the placeholder `database_id` in `wrangler.toml`.
3. `npm run db:migrate:remote`
4. `npm run key:new -- owner my-laptop --remote --apply` (the raw `dck_...` key is shown **once**).
5. *(Optional)* set `DEFAULT_TIMEZONE` in `wrangler.toml`, or run `npx wrangler secret put API_KEY` for single-user mode.
6. `npm run deploy`
7. Add the remote MCP server `https://day-count-mcp.<subdomain>.workers.dev/mcp` to your client with the header `Authorization: Bearer <key>`, or use it from Grok as shown above.

### Web dashboard and Cloudflare Access

`/dashboard` and `/dashboard/api/*` are protected twice: Cloudflare Access sits in front of the hostname, and the Worker
verifies the `Cf-Access-Jwt-Assertion` JWT itself (RS256 against `https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs`,
`aud` must contain `ACCESS_AUD`, `exp` checked). It **fails closed**: if either variable is unset, or the JWT is
missing or invalid, the dashboard returns `403`. `/mcp` keeps its API-key auth and is unaffected.

1. Zero Trust dashboard -> **Access -> Applications -> Add an application -> Self-hosted**.
2. Application domain: `day-count-mcp.<subdomain>.workers.dev`, path `dashboard` (this covers `/dashboard/api/*` too).
   Do not cover `/mcp`: MCP clients cannot complete an Access login.
   *(Alternatively, enable Access on the Worker under Workers & Pages -> the Worker -> Settings -> Domains & Routes -> workers.dev; that protects every path, including `/mcp`.)*
3. Add a policy, e.g. **Allow** -> Include -> Emails -> your address.
4. Copy the application's **Application Audience (AUD) Tag** from its overview page.
5. Your team domain is shown under **Settings -> Custom Pages** (`<team>.cloudflareaccess.com`).
6. Set both in `wrangler.toml` under `[vars]` (they are not secret), or with `npx wrangler secret put`:

   ```toml
   ACCESS_TEAM_DOMAIN = "<team>.cloudflareaccess.com"
   ACCESS_AUD = "<aud tag>"
   # Optional: whose data the dashboard shows (defaults to SINGLE_USER_ID, then "owner")
   # DASHBOARD_USER_ID = "owner"
   ```

7. Deploy and open `https://day-count-mcp.<subdomain>.workers.dev/dashboard`.

Locally (`npm run dev`) there is no Access in front, so `/dashboard` answers `403`. That is intentional.

### Moving from milestones-mcp

This project was called milestones-mcp. Version 0.2.0 uses a new Worker, a new database and new tool names
(`list_milestones` is now `list_day_counts`, `target_date` is now `date`), so deploy it next to the old one:

1. Export the old rows: `npx wrangler d1 execute milestones-mcp --remote --json --command "SELECT * FROM milestones"`.
2. Follow "Deploy to Cloudflare" above, then insert the rows into `day_counts` (`target_date` goes into `date`; `target_time` and `mode` are dropped).
3. Create a new Access application for the new hostname and point your MCP clients at the new URL with a new key.
4. Remove the old Worker and database once the new ones work.

To revoke a key, run the `UPDATE api_keys SET revoked_at …` command that `key:new` prints.

### Checks

```bash
npm run check        # typecheck + Biome lint + 94 tests (what CI runs)
npm run deploy:dry   # bundle only, no upload
```

## Date rules

- Dates are stored as `YYYY-MM-DD` and read in the item's time zone. There is no time of day.
- The day before the date is "1 day left", the date is "Today", and the day after is "Day 2".
- DST days count as one day.
- The pages recompute the count in the browser (`src/ui-shared.ts`), mirroring `src/time.ts`; `test/ui.test.ts` keeps them in sync.

## License

Licensed under [MITNC-1.1 (MIT + No Capture)](LICENSE). This is a **source-available** license, not OSI-approved open source. See the [official MITNC-1.1 text](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE).
