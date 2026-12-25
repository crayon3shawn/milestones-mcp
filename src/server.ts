/**
 * MCP server：工具與 ui:// 資源（MCP Apps extension）。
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
  updateMilestone,
  type MilestoneWithSteps,
  type StepRow,
} from "./db.ts";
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
export const SERVER_VERSION = "0.1.0";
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

// ---------- 驗證 schema ----------

const idSchema = (label: string) =>
  z.number({ error: `${label}需為正整數` }).int(`${label}需為正整數`).positive(`${label}需為正整數`);

const dateSchema = z
  .string({ error: "日期需為字串 YYYY-MM-DD" })
  .refine((v) => parseDate(v) !== null, { message: "日期需為有效的 YYYY-MM-DD，例如 2027-08-08" });

const timeSchema = z
  .string({ error: "時間需為字串 HH:MM" })
  .refine((v) => parseTime(v) !== null, { message: "時間需為 HH:MM（24 小時制），例如 09:30" });

const tzSchema = z
  .string({ error: "時區需為字串" })
  .refine((v) => isValidTimeZone(v), { message: "時區需為有效的 IANA 時區，例如 Australia/Brisbane" });

const modeSchema = z.enum(["countdown", "countup", "auto"], {
  error: "mode 只能是 countdown（倒數）、countup（正數累計）或 auto（自動）",
});

const titleSchema = z
  .string({ error: "標題需為字串" })
  .trim()
  .min(1, "標題不可為空白")
  .max(200, "標題最多 200 字");

const noteSchema = z.string().trim().max(1000, "備註最多 1000 字");
const categorySchema = z.string().trim().max(50, "分類最多 50 字");

// ---------- 輸出格式 ----------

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
    progress: steps.length ? { done, total: steps.length, text: `${done}/${steps.length} 完成` } : null,
  };
}

function describe(v: MilestoneView): string {
  const parts = [`${v.pinned ? "📌 " : ""}#${v.id} ${v.title}`, v.status.date_text, v.status.summary];
  if (v.category) parts.push(`分類：${v.category}`);
  if (v.progress) parts.push(`步驟 ${v.progress.text}`);
  if (v.archived) parts.push("已封存");
  return parts.join("｜");
}

function errorResult(err: unknown): CallToolResult {
  let message: string;
  if (err instanceof NotFoundError) message = err.message;
  else if (err instanceof Error) {
    message = /UNIQUE constraint failed/i.test(err.message)
      ? "每個使用者只能釘選一個項目，請稍後再試"
      : `操作失敗：${err.message}`;
  } else message = `操作失敗：${String(err)}`;
  return { isError: true, content: [{ type: "text", text: message }] };
}

function ok(text: string, structured: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text }], structuredContent: structured };
}

/** 空字串視為清除（null），undefined 表示不變更。 */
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

/** 精簡模式：只保留目前釘選（且未封存）的那一筆；沒有釘選時 milestones 為空陣列。 */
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
  if (pinned) return `目前釘選的主項目：\n${describe(pinned)}`;
  return data.total_count
    ? `尚未釘選任何項目（共有 ${data.total_count} 個項目）。可用 update_milestone 設定 pinned: true，或改用完整清單查看全部。`
    : "尚未釘選任何項目，目前也還沒有任何項目。";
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
      title: "倒數與里程碑",
      description: "倒數、正數累計與里程碑清單的互動卡片",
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
      title: "列出倒數與里程碑",
      description:
        "列出使用者的倒數／正數累計項目，回傳互動卡片與計算好的剩餘或已過時間、里程碑步驟與進度。預設不含已封存項目。" +
        "使用者只想看主倒數／精簡畫面（例如「我的主倒數還剩幾天」）時可傳 pinned_only: true，只回傳目前釘選的那一筆並顯示精簡卡片；若尚未釘選任何項目則只回傳提示，不會列出整串清單。",
      inputSchema: {
        include_archived: z.boolean({ error: "include_archived 需為 true 或 false" }).optional(),
        category: categorySchema.optional(),
        pinned_only: z
          .boolean({ error: "pinned_only 需為 true 或 false" })
          .optional()
          .describe("預設 false。true 時只回傳目前釘選的主項目（精簡卡片），忽略 include_archived 與 category"),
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
        const text = lines.length ? `共 ${lines.length} 個項目：\n${lines.join("\n")}` : "目前沒有任何項目。";
        return ok(text, data as unknown as Record<string, unknown>);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "create_milestone",
    {
      title: "新增項目",
      description:
        "新增倒數／正數累計項目。mode：countdown（未來倒數）、countup（從過去某天正數累計）、auto（未來倒數，到期後轉為正數累計）。",
      inputSchema: {
        title: titleSchema,
        target_date: dateSchema.describe("目標或起始日期 YYYY-MM-DD"),
        target_time: timeSchema.optional().describe("可選時間 HH:MM，未填視為 00:00"),
        mode: modeSchema.optional().describe("預設 auto"),
        timezone: tzSchema.optional().describe(`IANA 時區，預設 ${defaultTz}`),
        note: noteSchema.optional(),
        category: categorySchema.optional().describe("分類，例如：簽證、證照、生活、補助"),
        pinned: z.boolean({ error: "pinned 需為 true 或 false" }).optional().describe("釘選為小工具主項目（會取消原本的釘選）"),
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
        return ok(`已新增：${describe(view)}`, { milestone: view });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "update_milestone",
    {
      title: "更新項目",
      description:
        "更新項目欄位，也用來釘選／取消釘選（pinned）與封存／取消封存（archived）。target_time、note、category 傳 null 或空字串可清除。",
      inputSchema: {
        id: idSchema("id"),
        title: titleSchema.optional(),
        target_date: dateSchema.optional(),
        target_time: z.union([timeSchema, z.literal(""), z.null()]).optional(),
        mode: modeSchema.optional(),
        timezone: tzSchema.optional(),
        note: z.union([noteSchema, z.null()]).optional(),
        category: z.union([categorySchema, z.null()]).optional(),
        pinned: z.boolean({ error: "pinned 需為 true 或 false" }).optional(),
        archived: z.boolean({ error: "archived 需為 true 或 false" }).optional(),
      },
    },
    async ({ id, ...patch }) => {
      try {
        if (patch.pinned === true && patch.archived === true) {
          return errorResult(new Error("無法同時釘選並封存同一個項目"));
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
        return ok(`已更新：${describe(view)}`, { milestone: view });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "delete_milestone",
    {
      title: "刪除項目",
      description: "刪除項目及其所有里程碑步驟（無法復原）。若只是暫時不顯示，請改用 update_milestone 封存。",
      inputSchema: { id: idSchema("id") },
      annotations: { destructiveHint: true },
    },
    async ({ id }) => {
      try {
        const row = await deleteMilestone(db, userId, id);
        return ok(`已刪除：#${row.id} ${row.title}`, { deleted_id: row.id });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "add_milestone_step",
    {
      title: "新增里程碑步驟",
      description: "在項目下新增一個子步驟（例如：預約考試、繳費、體檢）。",
      inputSchema: {
        milestone_id: idSchema("milestone_id"),
        title: titleSchema,
        due_date: dateSchema.optional(),
        sort_order: z.number({ error: "sort_order 需為整數" }).int("sort_order 需為整數").optional(),
        done: z.boolean({ error: "done 需為 true 或 false" }).optional(),
      },
    },
    async ({ milestone_id, ...input }) => {
      try {
        const step = await addStep(db, userId, milestone_id, input);
        return ok(`已新增步驟：#${step.id} ${step.title}`, { step: toStepView(step) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "toggle_milestone_step",
    {
      title: "切換步驟完成狀態",
      description: "切換子步驟的完成狀態；指定 done 則直接設定為該值。",
      inputSchema: {
        step_id: idSchema("step_id"),
        done: z.boolean({ error: "done 需為 true 或 false" }).optional(),
      },
    },
    async ({ step_id, done }) => {
      try {
        const step = await toggleStep(db, userId, step_id, done);
        return ok(`步驟「${step.title}」${step.done ? "已完成" : "改為未完成"}`, { step: toStepView(step) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "delete_milestone_step",
    {
      title: "刪除里程碑步驟",
      description: "刪除一個子步驟。",
      inputSchema: { step_id: idSchema("step_id") },
      annotations: { destructiveHint: true },
    },
    async ({ step_id }) => {
      try {
        const step = await deleteStep(db, userId, step_id);
        return ok(`已刪除步驟：#${step.id} ${step.title}`, { deleted_step_id: step.id });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
