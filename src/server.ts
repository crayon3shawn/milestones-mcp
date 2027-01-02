/**
 * MCP server: tools and the ui:// resource (MCP Apps extension).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  createDayCount,
  deleteDayCount,
  listCategories,
  listDayCounts,
  NotFoundError,
  ValidationError,
  updateDayCount,
  type DayCountRow,
} from "./db.ts";
import pkg from "../package.json" with { type: "json" };
import { APP_HTML } from "./ui.ts";
import {
  computeStatus,
  DEFAULT_TIMEZONE,
  isValidTimeZone,
  parseDate,
  type DayCountStatus,
} from "./time.ts";

export const SERVER_NAME = "day-count-mcp";
export const SERVER_VERSION: string = pkg.version;
export const UI_URI = "ui://day-count/app.html";
export const UI_MIME = "text/html;profile=mcp-app";

const UI_META = {
  prefersBorder: true,
  csp: { connectDomains: [] as string[], resourceDomains: [] as string[] },
};

const TOOL_UI_META = {
  ui: { resourceUri: UI_URI, visibility: ["model"] },
  "ui/resourceUri": UI_URI,
};
/** For the tools the card itself calls; some hosts (Grok) require "app" to be listed explicitly. */
const CARD_TOOL_META = { ...TOOL_UI_META, ui: { ...TOOL_UI_META.ui, visibility: ["model", "app"] } };

export interface ServerOptions {
  db: D1Database;
  userId: string;
  defaultTimezone?: string;
  now?: () => number;
  /** Absolute URL of the read-only web dashboard (GET /dashboard on this Worker). */
  dashboardUrl?: string;
}

// ---------- Validation schemas ----------

const idSchema = (label: string) =>
  z
    .number({ error: `${label} must be a positive integer` })
    .int(`${label} must be a positive integer`)
    .positive(`${label} must be a positive integer`);

const dateSchema = z
  .string({ error: "date must be a string in YYYY-MM-DD format" })
  .refine((v) => parseDate(v) !== null, { message: "date must be a valid YYYY-MM-DD date, e.g. 2027-08-08" });

const tzSchema = z
  .string({ error: "timezone must be a string" })
  .refine((v) => isValidTimeZone(v), { message: "timezone must be a valid IANA time zone, e.g. Europe/London" });

const titleSchema = z
  .string({ error: "title must be a string" })
  .trim()
  .min(1, "title must not be blank")
  .max(200, "title must be at most 200 characters");

const noteSchema = z.string().trim().max(1000, "note must be at most 1000 characters");
const categorySchema = z.string().trim().max(50, "category must be at most 50 characters");

// ---------- Output shapes ----------

export interface DayCountView {
  id: number;
  title: string;
  date: string;
  timezone: string;
  note: string | null;
  category: string | null;
  pinned: boolean;
  archived: boolean;
  created_at: string;
  updated_at: string;
  status: DayCountStatus;
}

export function toDayCountView(m: DayCountRow, nowMs: number): DayCountView {
  return {
    id: m.id,
    title: m.title,
    date: m.date,
    timezone: m.timezone,
    note: m.note,
    category: m.category,
    pinned: !!m.pinned,
    archived: !!m.archived,
    created_at: m.created_at,
    updated_at: m.updated_at,
    status: computeStatus(m, nowMs),
  };
}

function describe(v: DayCountView): string {
  const parts = [`${v.pinned ? "📌 " : ""}#${v.id} ${v.title}`, v.status.date_text, v.status.label];
  if (v.category) parts.push(`category: ${v.category}`);
  if (v.archived) parts.push("archived");
  return parts.join(" | ");
}

/**
 * Turns an error into a tool error result. Only errors we raised on purpose
 * (NotFoundError / ValidationError) are shown verbatim; anything else is logged
 * and replaced with a generic message so D1/SQLite internals never leak.
 */
export function errorResult(err: unknown): CallToolResult {
  let message: string;
  if (err instanceof NotFoundError || err instanceof ValidationError) {
    message = err.message;
  } else if (err instanceof Error && /UNIQUE constraint failed: day_counts\.user_id/i.test(err.message)) {
    message = "Only one item per user can be pinned; please retry.";
  } else {
    console.error("tool error", err);
    message = "Internal error, please try again later.";
  }
  return { isError: true, content: [{ type: "text", text: message }] };
}

function ok(text: string, structured: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text }], structuredContent: structured };
}

/** Empty string clears the field (null); undefined leaves it unchanged. */
function blankToNull(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const t = v.trim();
  return t === "" ? null : t;
}

export interface ListData {
  now_ms: number;
  default_timezone: string;
  include_archived: boolean;
  category: string | null;
  categories: string[];
  pinned_id: number | null;
  count: number;
  day_counts: DayCountView[];
  /** What the chat card shows. */
  card?: CardSummary;
  /** How the card first looks; the user can switch on the card. */
  card_style?: "calendar" | "flip";
  dashboard_url?: string | null;
}

/**
 * Display order everywhere: pinned first, then today and countdowns (soonest first),
 * then Day N items (most recent date first), then archived ones.
 */
export function sortDayCounts(items: DayCountView[]): DayCountView[] {
  const group = (m: DayCountView) => (m.archived ? 3 : m.pinned ? 0 : m.status.phase === "day_n" ? 2 : 1);
  return [...items].sort((a, b) => group(a) - group(b) || a.status.count - b.status.count || a.id - b.id);
}

/** Max calendar pages on the card: in the overview, and when specific items were asked for. */
export const CARD_OTHERS_LIMIT = 3;
export const CARD_SELECTED_LIMIT = 12;

export type CardChange = "created" | "updated" | "deleted";

export interface CardSummary {
  /** Set when the card shows the item a tool has just changed. */
  change: CardChange | null;
  pinned: DayCountView | null;
  others: DayCountView[];
  /** All of the user's non-archived items, shown or not. */
  total: number;
}

/** Overview card: the pinned item and the first few others. */
export function toCardSummary(items: DayCountView[]): CardSummary {
  const active = sortDayCounts(items.filter((m) => !m.archived));
  return { ...toSelectedCard(active, active.length), others: active.filter((m) => !m.pinned).slice(0, CARD_OTHERS_LIMIT) };
}

/** Card for exactly these items: the ones asked for, or the one just changed. */
export function toSelectedCard(items: DayCountView[], total: number, change: CardChange | null = null): CardSummary {
  const sorted = sortDayCounts(items);
  return {
    change,
    pinned: sorted.find((m) => m.pinned) ?? null,
    others: sorted.filter((m) => !m.pinned).slice(0, CARD_SELECTED_LIMIT),
    total,
  };
}

export type PinnedOnlyData = ListData & { pinned_only: true; total_count: number };

/** Compact mode: keep only the pinned (non-archived) item; day_counts is empty when nothing is pinned. */
export function toPinnedOnly(data: ListData): PinnedOnlyData {
  const pinned = data.day_counts.find((m) => m.pinned && !m.archived) ?? null;
  return {
    ...data,
    pinned_only: true,
    pinned_id: pinned ? pinned.id : null,
    total_count: data.count,
    count: pinned ? 1 : 0,
    day_counts: pinned ? [pinned] : [],
    card: toSelectedCard(pinned ? [pinned] : [], data.card?.total ?? data.count),
  };
}

export function pinnedOnlyText(data: PinnedOnlyData): string {
  const pinned = data.day_counts[0];
  if (pinned) return `Pinned item:\n${describe(pinned)}`;
  return data.total_count
    ? `No item is pinned yet (${data.total_count} item${data.total_count === 1 ? "" : "s"} in total). Use update_day_count with pinned: true, or list all items instead.`
    : "No item is pinned yet, and there are no items.";
}

export function createServer(opts: ServerOptions): McpServer {
  const { db, userId } = opts;
  const now = opts.now ?? (() => Date.now());
  const defaultTz =
    opts.defaultTimezone && isValidTimeZone(opts.defaultTimezone) ? opts.defaultTimezone : DEFAULT_TIMEZONE;

  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerResource(
    "day-count-app",
    UI_URI,
    {
      title: "Day Count",
      description: "Interactive card showing days left until a date, or which day it is since one",
      mimeType: UI_MIME,
      _meta: { ui: UI_META },
    },
    async () => ({
      contents: [{ uri: UI_URI, mimeType: UI_MIME, text: APP_HTML, _meta: { ui: UI_META } }],
    }),
  );

  const buildList = async (filter: { includeArchived?: boolean; category?: string; query?: string; ids?: number[] } = {}): Promise<ListData> => {
    const nowMs = now();
    const { category, ids } = filter;
    const query = filter.query?.toLowerCase();
    const includeArchived = !!filter.includeArchived;
    const all = sortDayCounts((await listDayCounts(db, userId, { includeArchived: true })).map((r) => toDayCountView(r, nowMs)));
    // An item named by id is shown even when it is archived
    const items = all.filter(
      (m) =>
        (ids ? ids.includes(m.id) : includeArchived || !m.archived) &&
        (!category || m.category === category) &&
        (!query || m.title.toLowerCase().includes(query)),
    );
    const selected = !!(ids || query || category || includeArchived);
    const categories = await listCategories(db, userId);
    const pinned = items.find((i) => i.pinned) ?? null;
    return {
      now_ms: nowMs,
      default_timezone: defaultTz,
      include_archived: includeArchived,
      category: category || null,
      categories,
      pinned_id: pinned ? pinned.id : null,
      count: items.length,
      day_counts: items,
      card: selected ? toSelectedCard(items, all.filter((m) => !m.archived).length) : toCardSummary(items),
      dashboard_url: opts.dashboardUrl ?? null,
    };
  };

  /** Structured result of a change: the card shows just the changed item. */
  const changed = async (change: CardChange, view: DayCountView) => ({
    card: toSelectedCard([view], (await listDayCounts(db, userId)).length, change),
    dashboard_url: opts.dashboardUrl ?? null,
  });

  server.registerTool(
    "list_day_counts",
    {
      title: "List Day Counts",
      description:
        "List the user's Day Counts as an interactive card. A future date shows the days left (the day before is \"1 day left\"), the date itself is \"Today\", " +
        "and a past date shows \"Day N\" with the date itself counted as Day 1. Archived items are excluded by default. " +
        "When the user only wants their main Day Count / compact view (e.g. \"how many days have I been in Australia?\" when that is pinned), pass pinned_only: true " +
        "to return just the pinned item as a compact card; if nothing is pinned, only a hint is returned (no full list). " +
        "When the user asks about specific items, pass query (part of the title) or ids so the card shows only those. " +
        "create_day_count, update_day_count and delete_day_count already show the changed item on a card; after changing several items, " +
        "one call with all their ids shows them together.",
      inputSchema: {
        ids: z
          .array(idSchema("ids"), { error: "ids must be a list of item ids" })
          .min(1, "ids must not be empty")
          .max(50, "ids must have at most 50 entries")
          .optional()
          .describe("Show only these items, archived ones included"),
        query: z
          .string({ error: "query must be a string" })
          .trim()
          .max(200, "query must be at most 200 characters")
          .optional()
          .describe("Show only items whose title contains this text (case-insensitive)"),
        card_style: z
          .enum(["calendar", "flip"], { error: 'card_style must be "calendar" or "flip"' })
          .optional()
          .describe('Default "calendar": every item is a calendar page. "flip" shows the first item as a flip clock; use it only when the user asks for that look'),
        include_archived: z.boolean({ error: "include_archived must be true or false" }).optional(),
        category: categorySchema.optional(),
        pinned_only: z
          .boolean({ error: "pinned_only must be true or false" })
          .optional()
          .describe("Default false. When true, return only the pinned item (compact card); all other filters are ignored"),
      },
      annotations: { readOnlyHint: true },
      _meta: CARD_TOOL_META,
    },
    async ({ ids, query, include_archived, category, pinned_only, card_style }) => {
      try {
        if (pinned_only) {
          const compact = toPinnedOnly(await buildList());
          return ok(pinnedOnlyText(compact), { ...compact, card_style: card_style ?? "calendar" });
        }
        const data = await buildList({ ids, query, category, includeArchived: include_archived });
        const lines = data.day_counts.map(describe);
        const missing = (ids ?? []).filter((id) => !data.day_counts.some((m) => m.id === id));
        const text =
          (lines.length
            ? `${lines.length} item${lines.length === 1 ? "" : "s"}:\n${lines.join("\n")}`
            : ids || query || category
              ? "No matching items."
              : "No items yet.") + (missing.length ? `\nNot shown (no match): ${missing.map((id) => `#${id}`).join(", ")}` : "");
        return ok(text, { ...data, card_style: card_style ?? "calendar" });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "create_day_count",
    {
      title: "Create Day Count",
      description:
        "Create a Day Count for one date. A future date counts down the days left; a past date counts up as \"Day N\", with the date itself as Day 1. A countdown switches to Day N by itself once the date passes.",
      inputSchema: {
        title: titleSchema,
        date: dateSchema.describe("The date to count to or from, YYYY-MM-DD"),
        timezone: tzSchema.optional().describe(`IANA time zone, default ${defaultTz}`),
        note: noteSchema.optional(),
        category: categorySchema.optional().describe("Category, e.g. Visa, License, Life, Benefits"),
        pinned: z.boolean({ error: "pinned must be true or false" }).optional().describe("Pin as the main widget item (unpins the previous one)"),
      },
      _meta: TOOL_UI_META,
    },
    async (args) => {
      try {
        const row = await createDayCount(db, userId, {
          title: args.title,
          date: args.date,
          timezone: args.timezone ?? defaultTz,
          note: blankToNull(args.note) ?? null,
          category: blankToNull(args.category) ?? null,
          pinned: !!args.pinned,
        });
        const view = toDayCountView(row, now());
        return ok(`Created: ${describe(view)}`, { day_count: view, ...(await changed("created", view)) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "update_day_count",
    {
      title: "Update Day Count",
      description:
        "Update an item's fields; also used to pin/unpin (pinned) and archive/unarchive (archived). Pass null or an empty string to clear note or category.",
      inputSchema: {
        id: idSchema("id"),
        title: titleSchema.optional(),
        date: dateSchema.optional(),
        timezone: tzSchema.optional(),
        note: z.union([noteSchema, z.null()]).optional(),
        category: z.union([categorySchema, z.null()]).optional(),
        pinned: z.boolean({ error: "pinned must be true or false" }).optional(),
        archived: z.boolean({ error: "archived must be true or false" }).optional(),
      },
      _meta: CARD_TOOL_META,
    },
    async ({ id, ...patch }) => {
      try {
        if (patch.pinned === true && patch.archived === true) {
          return errorResult(new ValidationError("An item cannot be pinned and archived at the same time"));
        }
        const row = await updateDayCount(db, userId, id, {
          title: patch.title,
          date: patch.date,
          timezone: patch.timezone,
          note: blankToNull(patch.note),
          category: blankToNull(patch.category),
          pinned: patch.pinned,
          archived: patch.archived,
        });
        const view = toDayCountView(row, now());
        return ok(`Updated: ${describe(view)}`, { day_count: view, ...(await changed("updated", view)) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "delete_day_count",
    {
      title: "Delete Day Count",
      description: "Permanently delete an item (cannot be undone). To hide it temporarily, archive it with update_day_count instead.",
      inputSchema: { id: idSchema("id") },
      annotations: { destructiveHint: true },
      _meta: TOOL_UI_META,
    },
    async ({ id }) => {
      try {
        const row = await deleteDayCount(db, userId, id);
        return ok(`Deleted: #${row.id} ${row.title}`, { deleted_id: row.id, ...(await changed("deleted", toDayCountView(row, now()))) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
