# Milestones MCP App

[![CI](https://github.com/crayon3shawn/milestones-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/crayon3shawn/milestones-mcp/actions/workflows/ci.yml) [![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](LICENSE) [![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020.svg?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/) [![Tests: 96 passing](https://img.shields.io/badge/Tests-96%20passing-brightgreen.svg)](#checks) [![Works with Grok](https://img.shields.io/badge/Works%20with-Grok-000000.svg)](#use-it-with-grok)

A remote **MCP server + interactive MCP App** for tracking **D-Day** dates, running on **Cloudflare Workers + D1** — with a ready-to-run **Grok agent**.

Every item is a single date node: future dates are **countdowns** (`D-78`), today is **`D-Day`**, and once the date passes the item automatically becomes a **milestone** (`D+12`). Ask *"how many days until my half marathon?"* and the assistant answers from live data. In an MCP Apps-capable client it also renders a card with a giant `D-N` label, a ticking remaining-time clock and a list of all your D-Days.

> **繁體中文摘要：** 架在 Cloudflare Workers + D1 上的 MCP server 與 MCP App，以單一日期節點管理 D-Day：未來日期倒數（D-N）、當天為 D-Day、過去日期自動成為里程碑（D+N），並附 Grok（xAI）agent 範例。卡片預設英文，並支援繁體中文（依客戶端語系自動切換）。

![Milestones MCP card (synthetic sample data)](docs/demo.png)

## Why

Countdowns are a tiny problem, but a good test bed for what a modern MCP server should look like:

- **Stateless Streamable HTTP on the edge**: one Worker, no sessions, D1 for storage, deployable on the free tier.
- **MCP Apps (`ui://`)**: the tool result is a real interactive UI, not just text. The card calls tools back through the host.
- **Model-agnostic**: the same server works from Grok (remote MCP or function calling), Claude and any other MCP client.
- **Production habits at small scale**: hashed, revocable API keys, per-user isolation, bind-only SQL, sanitized errors, CI.

## Features

- **D-Day model**: one uniform item type: `D-N` before the date, `D-Day` on the day, `D+N` after (no modes to choose).
- **Calendar-accurate**: the day count is the calendar-date difference in the item's own time zone, not `floor(ms / 86400000)`.
- **Slim chat card**: glance-only: the pinned item, the next 3 upcoming items, two counts, and an **Open full view** link to `/dashboard`. Editing goes through the tools; the card has no write actions.
- **Web dashboard** (`GET /dashboard`, read-only): every item (upcoming, past, archived), status / category / search filters, grouping (status, category, month), list, grid or timeline view, a hero card for the pinned/next item, live ticking countdowns, progress bars, category colours, a days/weeks/months/Y-M-D unit switch, a detail drawer with full notes, and a per-month chart. Protected by Cloudflare Access (see below).
- **Live card**: countdowns tick (`5d 14:38:11 left`); milestones show elapsed calendar time (`1 year 6 months · 3 days ago`).
- **Pinned item**: one per user, shown as the hero of the card; `pinned_only: true` returns just that item.
- **Categories & archive**: archived items are hidden by default.
- **Time-zone aware**: an IANA zone per item (default `UTC`, set `DEFAULT_TIMEZONE`).
- **i18n card**: English by default, plus 繁體中文, picked from the host's `hostContext.locale` (falls back to the browser language).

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
  time.ts     D-Day / calendar-date math (IANA time zones)
  ui.ts       Slim chat card (English default, zh-TW; live status mirrors time.ts)
  ui-theme.ts Shared frosted-glass theme tokens (copy between the MCP app repos)
  dashboard.ts Read-only web dashboard page + /dashboard/api/milestones data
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
| `list_milestones` | List items as an interactive card + `structuredContent` (`phase`, `day_delta`, `dday_label`, remaining/elapsed time) | `include_archived?`, `category?`, `pinned_only?` (default `false`) |
| `create_milestone` | Create a D-Day item | `title`, `target_date` (`YYYY-MM-DD`), `target_time?` (`HH:MM`), `timezone?`, `note?`, `category?`, `repeat?` (`none` \| `yearly`), `pinned?` |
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
3. `npm run db:migrate:remote` *(fresh install; existing databases: see "Upgrading" below)*
4. `npm run key:new -- owner my-laptop --remote --apply` (the raw `msk_...` key is shown **once**).
5. *(Optional)* set `DEFAULT_TIMEZONE` in `wrangler.toml`, or run `npx wrangler secret put API_KEY` for single-user mode.
6. `npm run deploy`
7. Add the remote MCP server `https://milestones-mcp.<subdomain>.workers.dev/mcp` to your client with the header `Authorization: Bearer <key>`, or use it from Grok as shown above.

### Web dashboard and Cloudflare Access

`/dashboard` and `/dashboard/api/*` are protected twice: Cloudflare Access sits in front of the hostname, and the Worker
verifies the `Cf-Access-Jwt-Assertion` JWT itself (RS256 against `https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs`,
`aud` must contain `ACCESS_AUD`, `exp` checked). It **fails closed**: if either variable is unset, or the JWT is
missing or invalid, the dashboard returns `403`. `/mcp` keeps its API-key auth and is unaffected.

1. Zero Trust dashboard -> **Access -> Applications -> Add an application -> Self-hosted**.
2. Application domain: `milestones-mcp.<subdomain>.workers.dev`, path `dashboard` (this covers `/dashboard/api/*` too).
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

7. Deploy and open `https://milestones-mcp.<subdomain>.workers.dev/dashboard`.

Locally (`npm run dev`) there is no Access in front, so `/dashboard` answers `403`. That is intentional.

### Shared visual style (`src/ui-theme.ts`)

The card and the dashboard share one CSS block, `UI_THEME_CSS` in `src/ui-theme.ts`: frosted-glass surfaces
(`.glass`, `backdrop-filter: blur`) over a soft gradient, light and dark via `prefers-color-scheme`, system fonts,
a 4px spacing scale, and AA-contrast text tokens. A solid surface is used when `backdrop-filter` is unsupported or
when `prefers-reduced-transparency` / `prefers-contrast: more` is set. The file has no imports, so it can be copied
as-is into sub-tracker-mcp and fitness-training-mcp.

### Upgrading: yearly repeat (migration `0003_repeat.sql`)

`0003_repeat.sql` adds a `repeat` column (`none` | `yearly`). A `yearly` item (birthday, anniversary) counts down to its
next occurrence once the original date has passed, and its `status` adds `occurrence_date`, `anniversary`, `since` and
`cycle_start_epoch_ms`. Order matters here too, but the other way round:

1. **Apply the migration first**: `npm run db:migrate:remote` (the new Worker writes the `repeat` column).
2. **Then deploy** the Worker: `npm run deploy`.

### Upgrading from the steps version (migration `0002_drop_steps.sql`)

The steps/checklist feature has been removed and `0002_drop_steps.sql` drops the `milestone_steps` table. Order matters:

1. **Deploy the Worker first** (`npm run deploy`) so no running code reads `milestone_steps` anymore.
2. **Then** apply the migration: `npm run db:migrate:remote`.

The `milestones` table is not rebuilt; its legacy `mode` column is kept but ignored. (Fresh installs can simply run step 3 above before deploying.)

To revoke a key, run the `UPDATE api_keys SET revoked_at …` command that `key:new` prints.

### Checks

```bash
npm run check        # typecheck + Biome lint + 96 tests (what CI runs)
npm run deploy:dry   # bundle only, no upload
```

## Date & time rules

- Dates are stored as `YYYY-MM-DD` with an optional `HH:MM` (defaults to 00:00), in the item's time zone.
- `day_delta` compares **calendar dates** in the item's time zone, so the label flips exactly at local midnight and DST days count as one day.
- "X years Y months" uses **calendar months** and clamps month-ends (Jan 31 + 1 month = Feb 28/29).
- The card's live calculation (`src/ui.ts`) mirrors `src/time.ts`; a parity test (`test/ui.test.ts`) keeps them in sync.

## License

Licensed under [MITNC-1.1 (MIT + No Capture)](LICENSE). This is a **source-available** license, not OSI-approved open source. See the [official MITNC-1.1 text](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE).
