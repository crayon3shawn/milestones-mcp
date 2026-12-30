/**
 * MCP server: tools and the ui:// resource (MCP Apps extension).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  createMilestone,
  deleteMilestone,
  listCategories,
  listMilestones,
  NotFoundError,
  ValidationError,
  updateMilestone,
  type MilestoneRow,
} from "./db.ts";
import pkg from "../package.json" with { type: "json" };
import { APP_HTML } from "./ui.ts";
import {
  computeStatus,
  DEFAULT_TIMEZONE,
  isValidTimeZone,
  parseDate,
  parseTime,
  type MilestoneStatus,
} from "./time.ts";

export const SERVER_NAME = "milestones-mcp";
export const SERVER_VERSION: string = pkg.version;
export const UI_URI = "ui://milestones/app.html";
export const UI_MIME = "text/html;profile=mcp-app";

const UI_META = {
  prefersBorder: true,
  csp: { connectDomains: [] as string[], resourceDomains: [] as string[] },
};

const TOOL_UI_META = {
  ui: { resourceUri: UI_URI },
  "ui/resourceUri": UI_URI,
};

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

const timeSchema = z
  .string({ error: "time must be a string in HH:MM format" })
  .refine((v) => parseTime(v) !== null, { message: "time must be HH:MM (24-hour clock), e.g. 09:30" });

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
const repeatSchema = z
  .enum(["none", "yearly"], { error: 'repeat must be "none" or "yearly"' })
  .describe('"yearly" for birthdays/anniversaries: after the date passes it counts down to the next occurrence. Default "none"');

// ---------- Output shapes ----------

export interface MilestoneView {
  id: number;
  title: string;
  target_date: string;
  target_time: string | null;
  timezone: string;
  note: string | null;
  category: string | null;
  repeat: "none" | "yearly";
  pinned: boolean;
  archived: boolean;
  created_at: string;
  updated_at: string;
  status: MilestoneStatus;
}

export function toMilestoneView(m: MilestoneRow, nowMs: number): MilestoneView {
  return {
    id: m.id,
    title: m.title,
    target_date: m.target_date,
    target_time: m.target_time,
    timezone: m.timezone,
    note: m.note,
    category: m.category,
    repeat: m.repeat === "yearly" ? "yearly" : "none",
    pinned: !!m.pinned,
    archived: !!m.archived,
    created_at: m.created_at,
    updated_at: m.updated_at,
    status: computeStatus(m, nowMs),
  };
}

function describe(v: MilestoneView): string {
  const parts = [`${v.pinned ? "📌 " : ""}#${v.id} ${v.title}`, v.status.date_text, v.status.summary];
  if (v.category) parts.push(`category: ${v.category}`);
  if (v.repeat === "yearly") parts.push("repeats yearly");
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
  } else if (err instanceof Error && /UNIQUE constraint failed: milestones\.user_id/i.test(err.message)) {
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
  milestones: MilestoneView[];
  /** Glance-only summary rendered by the slim chat card. */
  card?: CardSummary;
  dashboard_url?: string | null;
}

/** Max rows in the card's "Next up" list. */
export const CARD_NEXT_LIMIT = 3;

export interface CardSummary {
  pinned: MilestoneView | null;
  /** Next upcoming (D-Day or future) non-archived items, soonest first, excluding the pinned one. */
  next: MilestoneView[];
  upcoming_count: number;
  past_count: number;
}

/** Slim card content: pinned item + next CARD_NEXT_LIMIT upcoming items + two counts. */
export function toCardSummary(items: MilestoneView[]): CardSummary {
  const active = items.filter((m) => !m.archived);
  const pinned = active.find((m) => m.pinned) ?? null;
  const upcoming = active
    .filter((m) => m.status.phase !== "milestone")
    .sort((a, b) => a.status.target_epoch_ms - b.status.target_epoch_ms);
  return {
    pinned,
    next: upcoming.filter((m) => m !== pinned).slice(0, CARD_NEXT_LIMIT),
    upcoming_count: upcoming.length,
    past_count: active.length - upcoming.length,
  };
}

export type PinnedOnlyData = ListData & { pinned_only: true; total_count: number };

/** Compact mode: keep only the pinned (non-archived) item; milestones is empty when nothing is pinned. */
export function toPinnedOnly(data: ListData): PinnedOnlyData {
  const pinned = data.milestones.find((m) => m.pinned && !m.archived) ?? null;
  return {
    ...data,
    pinned_only: true,
    pinned_id: pinned ? pinned.id : null,
    total_count: data.count,
    count: pinned ? 1 : 0,
    milestones: pinned ? [pinned] : [],
  };
}

export function pinnedOnlyText(data: PinnedOnlyData): string {
  const pinned = data.milestones[0];
  if (pinned) return `Pinned item:\n${describe(pinned)}`;
  return data.total_count
    ? `No item is pinned yet (${data.total_count} item${data.total_count === 1 ? "" : "s"} in total). Use update_milestone with pinned: true, or list all items instead.`
    : "No item is pinned yet, and there are no items.";
}

export function createServer(opts: ServerOptions): McpServer {
  const { db, userId } = opts;
  const now = opts.now ?? (() => Date.now());
  const defaultTz =
    opts.defaultTimezone && isValidTimeZone(opts.defaultTimezone) ? opts.defaultTimezone : DEFAULT_TIMEZONE;

  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerResource(
    "milestones-app",
    UI_URI,
    {
      title: "D-Day Countdowns & Milestones",
      description: "Interactive card for D-Day countdowns (D-N) and milestones (D+N)",
      mimeType: UI_MIME,
      _meta: { ui: UI_META },
    },
    async () => ({
      contents: [{ uri: UI_URI, mimeType: UI_MIME, text: APP_HTML, _meta: { ui: UI_META } }],
    }),
  );

  const buildList = async (includeArchived: boolean, category?: string): Promise<ListData> => {
    const nowMs = now();
    const rows = await listMilestones(db, userId, { includeArchived, category: category || null });
    const items = rows.map((r) => toMilestoneView(r, nowMs));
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
      milestones: items,
      card: toCardSummary(includeArchived || category ? (await listMilestones(db, userId, {})).map((r) => toMilestoneView(r, nowMs)) : items),
      dashboard_url: opts.dashboardUrl ?? null,
    };
  };

  server.registerTool(
    "list_milestones",
    {
      title: "List D-Day items",
      description:
        "List the user's D-Day date nodes as an interactive card. Each item is labelled by calendar-date difference in its time zone: " +
        "future dates are countdowns (D-N), today is D-Day, past dates are milestones (D+N). Archived items are excluded by default. " +
        "When the user only wants their main countdown / compact view (e.g. \"how many days until my main D-Day?\"), pass pinned_only: true " +
        "to return just the pinned item as a compact card; if nothing is pinned, only a hint is returned (no full list).",
      inputSchema: {
        include_archived: z.boolean({ error: "include_archived must be true or false" }).optional(),
        category: categorySchema.optional(),
        pinned_only: z
          .boolean({ error: "pinned_only must be true or false" })
          .optional()
          .describe("Default false. When true, return only the pinned item (compact card); include_archived and category are ignored"),
      },
      annotations: { readOnlyHint: true },
      _meta: TOOL_UI_META,
    },
    async ({ include_archived, category, pinned_only }) => {
      try {
        if (pinned_only) {
          const compact = toPinnedOnly(await buildList(false));
          return ok(pinnedOnlyText(compact), compact as unknown as Record<string, unknown>);
        }
        const data = await buildList(!!include_archived, category);
        const lines = data.milestones.map(describe);
        const text = lines.length ? `${lines.length} item${lines.length === 1 ? "" : "s"}:\n${lines.join("\n")}` : "No items yet.";
        return ok(text, data as unknown as Record<string, unknown>);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "create_milestone",
    {
      title: "Create D-Day item",
      description:
        "Create a D-Day date node. A future date counts down (D-N), today is D-Day, and once the date passes it automatically becomes a milestone (D+N). " +
        'Set repeat: "yearly" for birthdays and anniversaries so it counts down to the next occurrence instead.',
      inputSchema: {
        title: titleSchema,
        target_date: dateSchema.describe("Target date YYYY-MM-DD"),
        target_time: timeSchema.optional().describe("Optional time HH:MM (defaults to 00:00)"),
        timezone: tzSchema.optional().describe(`IANA time zone, default ${defaultTz}`),
        note: noteSchema.optional(),
        category: categorySchema.optional().describe("Category, e.g. Visa, License, Life, Benefits"),
        repeat: repeatSchema.optional(),
        pinned: z.boolean({ error: "pinned must be true or false" }).optional().describe("Pin as the main widget item (unpins the previous one)"),
      },
    },
    async (args) => {
      try {
        const row = await createMilestone(db, userId, {
          title: args.title,
          target_date: args.target_date,
          target_time: args.target_time ?? null,
          timezone: args.timezone ?? defaultTz,
          note: blankToNull(args.note) ?? null,
          category: blankToNull(args.category) ?? null,
          repeat: args.repeat ?? "none",
          pinned: !!args.pinned,
        });
        const view = toMilestoneView(row, now());
        return ok(`Created: ${describe(view)}`, { milestone: view });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "update_milestone",
    {
      title: "Update D-Day item",
      description:
        "Update an item's fields; also used to pin/unpin (pinned) and archive/unarchive (archived). Pass null or an empty string to clear target_time, note or category.",
      inputSchema: {
        id: idSchema("id"),
        title: titleSchema.optional(),
        target_date: dateSchema.optional(),
        target_time: z.union([timeSchema, z.literal(""), z.null()]).optional(),
        timezone: tzSchema.optional(),
        note: z.union([noteSchema, z.null()]).optional(),
        category: z.union([categorySchema, z.null()]).optional(),
        repeat: repeatSchema.optional(),
        pinned: z.boolean({ error: "pinned must be true or false" }).optional(),
        archived: z.boolean({ error: "archived must be true or false" }).optional(),
      },
    },
    async ({ id, ...patch }) => {
      try {
        if (patch.pinned === true && patch.archived === true) {
          return errorResult(new ValidationError("An item cannot be pinned and archived at the same time"));
        }
        const row = await updateMilestone(db, userId, id, {
          title: patch.title,
          target_date: patch.target_date,
          target_time: blankToNull(patch.target_time),
          timezone: patch.timezone,
          note: blankToNull(patch.note),
          category: blankToNull(patch.category),
          repeat: patch.repeat,
          pinned: patch.pinned,
          archived: patch.archived,
        });
        const view = toMilestoneView(row, now());
        return ok(`Updated: ${describe(view)}`, { milestone: view });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "delete_milestone",
    {
      title: "Delete D-Day item",
      description: "Permanently delete an item (cannot be undone). To hide it temporarily, archive it with update_milestone instead.",
      inputSchema: { id: idSchema("id") },
      annotations: { destructiveHint: true },
    },
    async ({ id }) => {
      try {
        const row = await deleteMilestone(db, userId, id);
        return ok(`Deleted: #${row.id} ${row.title}`, { deleted_id: row.id });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
