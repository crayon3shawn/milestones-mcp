/**
 * MCP server: tools and the ui:// resource (MCP Apps extension).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  addStep,
  createMilestone,
  deleteMilestone,
  deleteStep,
  listCategories,
  listMilestones,
  NotFoundError,
  toggleStep,
  ValidationError,
  updateMilestone,
  type MilestoneWithSteps,
  type StepRow,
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
  type Mode,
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
}

// ---------- Validation schemas ----------

const idSchema = (label: string) =>
  z.number({ error: `${label} must be a positive integer` }).int(`${label} must be a positive integer`).positive(`${label} must be a positive integer`);

const dateSchema = z
  .string({ error: "date must be a YYYY-MM-DD string" })
  .refine((v) => parseDate(v) !== null, { message: "date must be a valid YYYY-MM-DD, e.g. 2027-08-08" });

const timeSchema = z
  .string({ error: "time must be an HH:MM string" })
  .refine((v) => parseTime(v) !== null, { message: "time must be HH:MM (24-hour), e.g. 09:30" });

const tzSchema = z
  .string({ error: "timezone must be a string" })
  .refine((v) => isValidTimeZone(v), { message: "timezone must be a valid IANA time zone, e.g. Europe/London" });

const modeSchema = z.enum(["countdown", "countup", "auto"], {
  error: "mode must be countdown, countup or auto",
});

const titleSchema = z
  .string({ error: "title must be a string" })
  .trim()
  .min(1, "title must not be blank")
  .max(200, "title must be at most 200 characters");

const noteSchema = z.string().trim().max(1000, "note must be at most 1000 characters");
const categorySchema = z.string().trim().max(50, "category must be at most 50 characters");

// ---------- Output shapes ----------

export interface StepView {
  id: number;
  milestone_id: number;
  title: string;
  done: boolean;
  due_date: string | null;
  sort_order: number;
}

export interface MilestoneView {
  id: number;
  title: string;
  target_date: string;
  target_time: string | null;
  mode: Mode;
  timezone: string;
  note: string | null;
  category: string | null;
  pinned: boolean;
  archived: boolean;
  created_at: string;
  updated_at: string;
  status: MilestoneStatus;
  steps: StepView[];
  progress: { done: number; total: number; text: string } | null;
}

export function toStepView(s: StepRow): StepView {
  return {
    id: s.id,
    milestone_id: s.milestone_id,
    title: s.title,
    done: !!s.done,
    due_date: s.due_date,
    sort_order: s.sort_order,
  };
}

export function toMilestoneView(m: MilestoneWithSteps, nowMs: number): MilestoneView {
  const steps = m.steps.map(toStepView);
  const done = steps.filter((s) => s.done).length;
  return {
    id: m.id,
    title: m.title,
    target_date: m.target_date,
    target_time: m.target_time,
    mode: m.mode,
    timezone: m.timezone,
    note: m.note,
    category: m.category,
    pinned: !!m.pinned,
    archived: !!m.archived,
    created_at: m.created_at,
    updated_at: m.updated_at,
    status: computeStatus(m, nowMs),
    steps,
    progress: steps.length ? { done, total: steps.length, text: `${done}/${steps.length} done` } : null,
  };
}

function describe(v: MilestoneView): string {
  const parts = [`${v.pinned ? "📌 " : ""}#${v.id} ${v.title}`, v.status.date_text, v.status.summary];
  if (v.category) parts.push(`category: ${v.category}`);
  if (v.progress) parts.push(`steps ${v.progress.text}`);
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
}

export type PinnedOnlyData = ListData & { pinned_only: true; total_count: number };

/** Compact mode: keep only the pinned (non-archived) item; empty when nothing is pinned. */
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
    ? `No item is pinned (${data.total_count} items in total). Pin one with update_milestone { pinned: true }, or list everything without pinned_only.`
    : "No item is pinned and there are no items yet.";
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
      title: "Milestones",
      description: "Interactive card for countdowns, count-ups and milestone checklists",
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
    };
  };

  server.registerTool(
    "list_milestones",
    {
      title: "List milestones",
      description:
        "List the user's countdown / count-up items as an interactive card, with computed time remaining or elapsed, milestone steps and progress. Archived items are excluded by default. " +
        "When the user only cares about their main countdown (e.g. \"how many days until my exam?\"), pass pinned_only: true to return just the pinned item as a compact card; if nothing is pinned only a hint is returned, not the whole list.",
      inputSchema: {
        include_archived: z.boolean({ error: "include_archived must be true or false" }).optional(),
        category: categorySchema.optional(),
        pinned_only: z
          .boolean({ error: "pinned_only must be true or false" })
          .optional()
          .describe("Default false. When true, return only the pinned item (compact card) and ignore include_archived and category"),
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
        const text = lines.length ? `${lines.length} item(s):\n${lines.join("\n")}` : "There are no items yet.";
        return ok(text, data as unknown as Record<string, unknown>);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "create_milestone",
    {
      title: "Create milestone",
      description:
        "Create a countdown / count-up item. mode: countdown (time left until a future date), countup (time elapsed since a past date), auto (counts down, then switches to count-up once the date passes).",
      inputSchema: {
        title: titleSchema,
        target_date: dateSchema.describe("Target or start date, YYYY-MM-DD"),
        target_time: timeSchema.optional().describe("Optional time HH:MM; defaults to 00:00"),
        mode: modeSchema.optional().describe("Default auto"),
        timezone: tzSchema.optional().describe(`IANA time zone, default ${defaultTz}`),
        note: noteSchema.optional(),
        category: categorySchema.optional().describe("Category, e.g. Work, Personal, Health, Travel"),
        pinned: z.boolean({ error: "pinned must be true or false" }).optional().describe("Pin as the hero item (unpins the previous one)"),
      },
    },
    async (args) => {
      try {
        const row = await createMilestone(db, userId, {
          title: args.title,
          target_date: args.target_date,
          target_time: args.target_time ?? null,
          mode: args.mode ?? "auto",
          timezone: args.timezone ?? defaultTz,
          note: blankToNull(args.note) ?? null,
          category: blankToNull(args.category) ?? null,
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
      title: "Update milestone",
      description:
        "Update an item's fields; also used to pin/unpin (pinned) and archive/unarchive (archived). Pass null or an empty string to clear target_time, note or category.",
      inputSchema: {
        id: idSchema("id"),
        title: titleSchema.optional(),
        target_date: dateSchema.optional(),
        target_time: z.union([timeSchema, z.literal(""), z.null()]).optional(),
        mode: modeSchema.optional(),
        timezone: tzSchema.optional(),
        note: z.union([noteSchema, z.null()]).optional(),
        category: z.union([categorySchema, z.null()]).optional(),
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
          mode: patch.mode,
          timezone: patch.timezone,
          note: blankToNull(patch.note),
          category: blankToNull(patch.category),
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
      title: "Delete milestone",
      description: "Delete an item and all of its steps (cannot be undone). To just hide it, archive it with update_milestone instead.",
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

  server.registerTool(
    "add_milestone_step",
    {
      title: "Add milestone step",
      description: "Add a sub-step to an item (e.g. book the exam, pay the fee, get a health check).",
      inputSchema: {
        milestone_id: idSchema("milestone_id"),
        title: titleSchema,
        due_date: dateSchema.optional(),
        sort_order: z.number({ error: "sort_order must be an integer" }).int("sort_order must be an integer").optional(),
        done: z.boolean({ error: "done must be true or false" }).optional(),
      },
    },
    async ({ milestone_id, ...input }) => {
      try {
        const step = await addStep(db, userId, milestone_id, input);
        return ok(`Added step: #${step.id} ${step.title}`, { step: toStepView(step) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "toggle_milestone_step",
    {
      title: "Toggle milestone step",
      description: "Toggle a step's done state; pass done to set it explicitly.",
      inputSchema: {
        step_id: idSchema("step_id"),
        done: z.boolean({ error: "done must be true or false" }).optional(),
      },
    },
    async ({ step_id, done }) => {
      try {
        const step = await toggleStep(db, userId, step_id, done);
        return ok(`Step "${step.title}" marked ${step.done ? "done" : "not done"}`, { step: toStepView(step) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "delete_milestone_step",
    {
      title: "Delete milestone step",
      description: "Delete a sub-step.",
      inputSchema: { step_id: idSchema("step_id") },
      annotations: { destructiveHint: true },
    },
    async ({ step_id }) => {
      try {
        const step = await deleteStep(db, userId, step_id);
        return ok(`Deleted step: #${step.id} ${step.title}`, { deleted_step_id: step.id });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
