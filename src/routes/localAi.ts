import express from "express";
import crypto from "crypto";
import { db, pool } from "../db.js";
import { authenticate } from "../middleware/auth.js";
import { logAction } from "../utils/audit.js";
import { getClientIp } from "../utils/ip.js";
import { computeYtdSummary, getDefaultClosedYtdPeriod, normalizeDateStr } from "../utils/ytdSummary.js";

const router = express.Router();

const OLLAMA_BASE_URL = (process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
const DEFAULT_OLLAMA_MODEL = process.env.OLLAMA_MODEL || "qwen2.5:7b";

const ALLOWED_STAGES = ["NewIntegration", "SandboxToProduction", "Delay", "Lost", "Expired", "SMPP"] as const;
const MAX_SOFT_DELETE_IDS = 3;
const ACTION_TTL_MS = 10 * 60 * 1000;

interface PendingAction {
  id: string;
  userId: number;
  userName: string;
  type: "create_customer" | "update_customer" | "soft_delete" | "create_internal_report" | "create_kpi";
  title: string;
  summary: string;
  details: Record<string, any>;
  diff?: Array<{ field: string; before: any; after: any }>;
  records?: Array<{ id: number; label: string }>;
  payload: any;
  createdAt: number;
}

const pendingActions = new Map<string, PendingAction>();

function cleanupExpiredActions() {
  const now = Date.now();
  for (const [id, action] of pendingActions.entries()) {
    if (now - action.createdAt > ACTION_TTL_MS) {
      pendingActions.delete(id);
    }
  }
}

function getAllowedMenus(user: any): string[] {
  if (user?.is_superadmin) {
    return [...ALLOWED_STAGES];
  }
  const menus = Array.isArray(user?.permissions?.menus) ? user.permissions.menus : [];
  return menus.filter((m: string) => (ALLOWED_STAGES as readonly string[]).includes(m));
}

function canAccessStage(user: any, stage: string): boolean {
  if (user?.is_superadmin) return true;
  const menus = Array.isArray(user?.permissions?.menus) ? user.permissions.menus : [];
  return menus.includes(stage);
}

function sanitizeDateInput(val: any): string | null {
  if (!val) return null;
  const str = String(val).trim();
  if (!str) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const parsed = new Date(str);
  if (isNaN(parsed.getTime())) return null;
  return parsed.toISOString().split("T")[0];
}

const OLLAMA_TOOLS = [
  {
    type: "function",
    function: {
      name: "query_customers",
      description: "Filter customers by stage, status, silent flag, sale_owner, keyword, date range, or overdue follow-up.",
      parameters: {
        type: "object",
        properties: {
          pipeline_stage: { type: "string", enum: ["NewIntegration", "SandboxToProduction", "Delay", "Lost", "Expired", "SMPP"] },
          status: { type: "string" },
          is_silent: { type: "boolean" },
          sale_owner: { type: "string" },
          search: { type: "string" },
          date_from: { type: "string" },
          date_to: { type: "string" },
          overdue_follow_up: { type: "boolean" },
          limit: { type: "number" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "get_ytd_and_pipeline_summary",
      description: "Get exact YTD Totals (Total Request, Waiting Start, Active Working, Go Silent, Complete -> Live/Pending/Canceled) or Stage Totals.",
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["ytd_today", "closed_month"] },
          view: { type: "string", enum: ["ytd", "stages"] }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "query_reports_and_kpi",
      description: "Query internal_reports or kpi_records by month (YYYY-MM) or search keyword.",
      parameters: {
        type: "object",
        required: ["source"],
        properties: {
          source: { type: "string", enum: ["internal_reports", "kpi_records"] },
          month: { type: "string" },
          search: { type: "string" },
          resolved_same_day: { type: "string", enum: ["Y", "N"] },
          limit: { type: "number" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "query_sms_logs",
      description: "Query SMS logs or summarize SMS volume/parts by route or sender.",
      parameters: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["list", "summary_by_route", "summary_by_sender"] },
          search: { type: "string" },
          date_from: { type: "string" },
          date_to: { type: "string" },
          limit: { type: "number" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "query_audit_logs",
      description: "Query recent audit logs (admin only).",
      parameters: {
        type: "object",
        properties: {
          entity: { type: "string" },
          action: { type: "string" },
          search: { type: "string" },
          limit: { type: "number" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "propose_create_customer",
      description: "Prepare confirmation card to create a customer.",
      parameters: {
        type: "object",
        required: ["customer_name"],
        properties: {
          customer_name: { type: "string" },
          pipeline_stage: { type: "string", enum: ["NewIntegration", "SandboxToProduction", "Delay", "Lost", "Expired", "SMPP"] },
          status: { type: "string" },
          type: { type: "string" },
          sale_owner: { type: "string" },
          pro_account: { type: "string" },
          priority: { type: "string" },
          content: { type: "string" },
          feedback_from_customer: { type: "string" },
          next_follow_up_date: { type: "string" },
          api_requests: { type: "number" },
          is_silent: { type: "boolean" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "propose_update_customer",
      description: "Prepare confirmation card to update a customer by id or customer_name.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "number" },
          customer_name: { type: "string" },
          new_customer_name: { type: "string" },
          pipeline_stage: { type: "string", enum: ["NewIntegration", "SandboxToProduction", "Delay", "Lost", "Expired", "SMPP"] },
          status: { type: "string" },
          feedback_from_customer: { type: "string" },
          sale_owner: { type: "string" },
          sale_updated: { type: "string" },
          pro_account: { type: "string" },
          priority: { type: "string" },
          next_follow_up_date: { type: "string" },
          date_to_production: { type: "string" },
          date_have_traffic: { type: "string" },
          api_requests: { type: "number" },
          is_silent: { type: "boolean" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "propose_soft_delete_records",
      description: "Prepare confirmation card to soft-delete 1 to 3 records by ID.",
      parameters: {
        type: "object",
        required: ["table", "ids"],
        properties: {
          table: { type: "string", enum: ["customers", "internal_reports", "kpi_records"] },
          ids: { type: "array", items: { type: "number" } }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "propose_create_report",
      description: "Prepare confirmation card to add an internal_reports or kpi_records entry.",
      parameters: {
        type: "object",
        required: ["target"],
        properties: {
          target: { type: "string", enum: ["internal_reports", "kpi_records"] },
          date: { type: "string" },
          action_tasks: { type: "string" },
          result: { type: "string" },
          company: { type: "string" },
          contact_name: { type: "string" },
          contact_by: { type: "string" },
          problem: { type: "string" },
          problem_type: { type: "string" },
          solution: { type: "string" },
          resolved_same_day: { type: "string", enum: ["Y", "N"] }
        }
      }
    }
  }
];

async function executeTool(
  toolName: string,
  args: any,
  user: any,
  collectedTables: any[],
  collectedActions: PendingAction[]
): Promise<any> {
  if (toolName === "query_customers") {
    const allowedMenus = getAllowedMenus(user);
    if (allowedMenus.length === 0) {
      return { error: "You do not have permission to view any customer stages." };
    }

    const params: any[] = [];
    const conditions: string[] = ["deleted_at IS NULL"];

    if (args?.pipeline_stage) {
      if (!canAccessStage(user, args.pipeline_stage)) {
        return { error: `Access denied for stage ${args.pipeline_stage}.` };
      }
      conditions.push("pipeline_stage = ?");
      params.push(args.pipeline_stage);
    } else if (!user.is_superadmin) {
      const placeholders = allowedMenus.map(() => "?").join(", ");
      conditions.push(`pipeline_stage IN (${placeholders})`);
      params.push(...allowedMenus);
    }

    if (args?.status) {
      conditions.push("LOWER(COALESCE(status, '')) = LOWER(?)");
      params.push(String(args.status).trim());
    }
    if (typeof args?.is_silent === "boolean") {
      conditions.push("COALESCE(is_silent, false) = ?");
      params.push(args.is_silent);
    }
    if (args?.sale_owner) {
      conditions.push("sale_owner ILIKE ?");
      params.push(`%${String(args.sale_owner).trim()}%`);
    }
    if (args?.search) {
      const q = `%${String(args.search).trim()}%`;
      conditions.push("(customer_name ILIKE ? OR content ILIKE ? OR feedback_from_customer ILIKE ? OR tags ILIKE ?)");
      params.push(q, q, q, q);
    }
    const dFrom = sanitizeDateInput(args?.date_from);
    if (dFrom) {
      conditions.push("create_date >= ?");
      params.push(dFrom);
    }
    const dTo = sanitizeDateInput(args?.date_to);
    if (dTo) {
      conditions.push("create_date <= ?");
      params.push(dTo);
    }
    if (args?.overdue_follow_up) {
      const today = new Date().toISOString().split("T")[0];
      conditions.push("next_follow_up_date IS NOT NULL AND next_follow_up_date <= ?");
      params.push(today);
    }

    const limit = Math.min(Math.max(1, Number(args?.limit) || 30), 100);
    const whereClause = conditions.join(" AND ");

    const rows = (await db
      .prepare(
        `SELECT id, customer_name, pipeline_stage, status, create_date, last_update,
                sale_owner, pro_account, priority, next_follow_up_date,
                COALESCE(api_requests, 0) as api_requests,
                COALESCE(is_silent, false) as is_silent,
                feedback_from_customer
         FROM customers
         WHERE ${whereClause}
         ORDER BY create_date DESC, id DESC
         LIMIT ?`
      )
      .all(...params, limit)) as any[];

    const formattedRows = rows.map((r) => ({
      id: r.id,
      customer_name: r.customer_name,
      pipeline_stage: r.pipeline_stage,
      status: r.pipeline_stage === "SandboxToProduction" ? "Live" : r.status || "Not Set",
      create_date: normalizeDateStr(r.create_date) || "",
      sale_owner: r.sale_owner || "",
      next_follow_up_date: normalizeDateStr(r.next_follow_up_date) || "",
      api_requests: Number(r.api_requests) || 0,
      is_silent: Boolean(r.is_silent),
      feedback: r.feedback_from_customer || ""
    }));

    const summaryRows = (await db
      .prepare(
        `SELECT pipeline_stage,
                CASE WHEN pipeline_stage = 'SandboxToProduction' THEN 'Live' ELSE COALESCE(NULLIF(TRIM(status), ''), 'Not Set') END as status_label,
                COALESCE(is_silent, false) as is_silent,
                COUNT(*)::int as cnt,
                COALESCE(SUM(api_requests), 0)::int as reqs
         FROM customers
         WHERE ${whereClause}
         GROUP BY pipeline_stage, status_label, COALESCE(is_silent, false)`
      )
      .all(...params)) as any[];

    let totalMatched = 0;
    let silentCount = 0;
    let totalApiRequests = 0;
    const byStage: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    for (const s of summaryRows) {
      const cnt = Number(s.cnt) || 0;
      totalMatched += cnt;
      totalApiRequests += Number(s.reqs) || 0;
      if (s.is_silent) silentCount += cnt;
      const stg = s.pipeline_stage || "Unassigned";
      byStage[stg] = (byStage[stg] || 0) + cnt;
      byStatus[s.status_label] = (byStatus[s.status_label] || 0) + cnt;
    }

    collectedTables.push({
      title: `Customers (${formattedRows.length} of ${totalMatched})`,
      columns: ["id", "customer_name", "pipeline_stage", "status", "create_date", "sale_owner", "next_follow_up_date", "api_requests", "is_silent"],
      rows: formattedRows
    });

    const compactCustomers = formattedRows.slice(0, 20).map((r) => ({
      id: r.id,
      name: r.customer_name,
      stage: r.pipeline_stage,
      status: r.status,
      create_date: r.create_date,
      sale_owner: r.sale_owner,
      next_follow_up: r.next_follow_up_date,
      api_requests: r.api_requests,
      is_silent: r.is_silent
    }));

    return {
      totalMatched,
      silentCount,
      totalApiRequests,
      byStage,
      byStatus,
      returnedInTable: formattedRows.length,
      sampleCustomers: compactCustomers
    };
  }

  if (toolName === "get_ytd_and_pipeline_summary") {
    if (!user.permissions?.can_view_dashboard && !user.is_superadmin) {
      return { error: "You do not have permission to view dashboard summaries." };
    }
    const mode = args?.mode === "closed_month" ? "closed_month" : "ytd_today";
    const view = args?.view === "stages" ? "stages" : "ytd";
    const now = new Date();
    const def = getDefaultClosedYtdPeriod(now);
    const periodStart = mode === "closed_month" ? def.periodStart : `${now.getFullYear()}-01-01`;
    const periodEnd = mode === "closed_month" ? def.periodEnd : normalizeDateStr(now) || `${now.getFullYear()}-12-31`;

    const ytd = await computeYtdSummary(periodStart, periodEnd);
    const t = ytd.totals;
    const pct = (n: number, base: number) => (base > 0 ? `${Math.round((n / base) * 100)}%` : "0%");

    const stageRows = (await db
      .prepare(
        `SELECT COALESCE(pipeline_stage, 'Unassigned') as stage, COUNT(*)::int as total
         FROM customers
         WHERE deleted_at IS NULL
         GROUP BY pipeline_stage
         ORDER BY total DESC`
      )
      .all()) as any[];

    if (view === "stages") {
      collectedTables.push({
        title: "Pipeline Stage Totals (All Active)",
        columns: ["stage", "total"],
        rows: stageRows
      });
    } else {
      collectedTables.push({
        title: `Year-To-Date Totals (${ytd.periodStart} to ${ytd.periodEnd})`,
        columns: ["metric", "count", "share", "api_requests"],
        rows: [
          { metric: "Total Request", count: t.totalRequest, share: "100%", api_requests: t.apiRequests.total },
          { metric: "Waiting Start", count: t.waitingStart, share: pct(t.waitingStart, t.totalRequest), api_requests: t.apiRequests.waitingStart },
          { metric: "Active Working", count: t.activeWorking, share: pct(t.activeWorking, t.totalRequest), api_requests: t.apiRequests.activeWorking },
          { metric: "Go Silent (Ticked)", count: t.goSilent, share: pct(t.goSilent, t.totalRequest), api_requests: t.apiRequests.goSilent },
          { metric: "Complete", count: t.complete, share: pct(t.complete, t.totalRequest), api_requests: t.apiRequests.complete },
          { metric: "Complete -> Live", count: t.live, share: pct(t.live, t.complete), api_requests: t.apiRequests.live },
          { metric: "Complete -> Pending", count: t.pending, share: pct(t.pending, t.complete), api_requests: t.apiRequests.pending },
          { metric: "Complete -> Canceled", count: t.canceled, share: pct(t.canceled, t.complete), api_requests: t.apiRequests.canceled }
        ]
      });
    }

    return {
      mode,
      view,
      periodStart: ytd.periodStart,
      periodEnd: ytd.periodEnd,
      ytdTotals: {
        totalRequest: t.totalRequest,
        waitingStart: t.waitingStart,
        activeWorking: t.activeWorking,
        goSilent: t.goSilent,
        complete: t.complete,
        live: t.live,
        pending: t.pending,
        canceled: t.canceled,
        totalApiRequests: t.apiRequests.total
      },
      stageCounts: stageRows
    };
  }

  if (toolName === "query_reports_and_kpi") {
    const source = args?.source;
    const limit = Math.min(Math.max(1, Number(args?.limit) || 25), 100);

    if (source === "internal_reports") {
      if (!user.permissions?.can_view_internal_reports && !user.is_superadmin) {
        return { error: "Access denied to Internal Reports." };
      }
      const conditions = ["deleted_at IS NULL"];
      const params: any[] = [];
      if (args?.month && /^\d{4}-\d{2}$/.test(String(args.month))) {
        conditions.push("strftime('%Y-%m', date) = ?");
        params.push(args.month);
      }
      if (args?.search) {
        const q = `%${String(args.search).trim()}%`;
        conditions.push("(action_tasks ILIKE ? OR result ILIKE ?)");
        params.push(q, q);
      }
      const rows = (await db
        .prepare(
          `SELECT id, date, action_tasks, result
           FROM internal_reports
           WHERE ${conditions.join(" AND ")}
           ORDER BY date DESC, id DESC
           LIMIT ?`
        )
        .all(...params, limit)) as any[];

      const formatted = rows.map((r) => ({
        id: r.id,
        date: normalizeDateStr(r.date) || "",
        action_tasks: r.action_tasks || "",
        result: r.result || ""
      }));
      collectedTables.push({
        title: `Internal Reports (${formatted.length})`,
        columns: ["id", "date", "action_tasks", "result"],
        rows: formatted
      });
      return { count: formatted.length, records: formatted };
    }

    if (source === "kpi_records") {
      if (!user.permissions?.can_view_kpi && !user.is_superadmin) {
        return { error: "Access denied to KPI / Reports." };
      }
      const conditions = ["deleted_at IS NULL"];
      const params: any[] = [];
      if (args?.month && /^\d{4}-\d{2}$/.test(String(args.month))) {
        conditions.push("strftime('%Y-%m', create_date) = ?");
        params.push(args.month);
      }
      if (args?.search) {
        const q = `%${String(args.search).trim()}%`;
        conditions.push("(company ILIKE ? OR contact_name ILIKE ? OR problem ILIKE ? OR solution ILIKE ?)");
        params.push(q, q, q, q);
      }
      if (args?.resolved_same_day === "Y" || args?.resolved_same_day === "N") {
        conditions.push("resolved_same_day = ?");
        params.push(args.resolved_same_day);
      }
      const rows = (await db
        .prepare(
          `SELECT id, create_date, company, contact_name, problem_type, problem, response_time, resolve_time, resolved_same_day
           FROM kpi_records
           WHERE ${conditions.join(" AND ")}
           ORDER BY create_date DESC, id DESC
           LIMIT ?`
        )
        .all(...params, limit)) as any[];

      const formatted = rows.map((r) => ({
        id: r.id,
        create_date: normalizeDateStr(r.create_date) || "",
        company: r.company || "",
        problem_type: r.problem_type || "",
        problem: r.problem || "",
        response_time: r.response_time || "",
        resolve_time: r.resolve_time || "",
        resolved_same_day: r.resolved_same_day || ""
      }));
      collectedTables.push({
        title: `KPI Records (${formatted.length})`,
        columns: ["id", "create_date", "company", "problem_type", "problem", "response_time", "resolve_time", "resolved_same_day"],
        rows: formatted
      });
      return { count: formatted.length, records: formatted };
    }

    return { error: "Invalid report source." };
  }

  if (toolName === "query_sms_logs") {
    if (!user.is_superadmin && !user.permissions?.can_view_sms_logs && !user.permissions?.menus?.includes("SMS")) {
      return { error: "Access denied to SMS logs." };
    }
    const conditions: string[] = ["1=1"];
    const params: any[] = [];
    if (args?.search) {
      const q = `%${String(args.search).trim()}%`;
      conditions.push("(phone_number ILIKE ? OR sender ILIKE ? OR route ILIKE ? OR content ILIKE ?)");
      params.push(q, q, q, q);
    }
    const dFrom = sanitizeDateInput(args?.date_from);
    if (dFrom) {
      conditions.push("time >= ?::timestamp");
      params.push(`${dFrom} 00:00:00`);
    }
    const dTo = sanitizeDateInput(args?.date_to);
    if (dTo) {
      conditions.push("time <= ?::timestamp");
      params.push(`${dTo} 23:59:59`);
    }
    const whereClause = conditions.join(" AND ");
    const mode = args?.mode || "list";

    if (mode === "summary_by_route" || mode === "summary_by_sender") {
      const groupCol = mode === "summary_by_route" ? "COALESCE(route, 'Unknown')" : "COALESCE(sender, 'Unknown')";
      const alias = mode === "summary_by_route" ? "route" : "sender";
      const rows = (await db
        .prepare(
          `SELECT ${groupCol} as ${alias}, COUNT(*)::int as messages, COALESCE(SUM(sms_parts), 0)::int as total_parts
           FROM sms_logs
           WHERE ${whereClause}
           GROUP BY ${groupCol}
           ORDER BY messages DESC
           LIMIT 50`
        )
        .all(...params)) as any[];
      collectedTables.push({
        title: `SMS Summary by ${alias}`,
        columns: [alias, "messages", "total_parts"],
        rows
      });
      return { summary: rows };
    }

    const limit = Math.min(Math.max(1, Number(args?.limit) || 30), 100);
    const rows = (await db
      .prepare(
        `SELECT id, time, sender, phone_number, route, sms_parts, content
         FROM sms_logs
         WHERE ${whereClause}
         ORDER BY time DESC, id DESC
         LIMIT ?`
      )
      .all(...params, limit)) as any[];

    collectedTables.push({
      title: `SMS Logs (${rows.length})`,
      columns: ["id", "time", "sender", "phone_number", "route", "sms_parts", "content"],
      rows
    });
    return { count: rows.length, logs: rows };
  }

  if (toolName === "query_audit_logs") {
    if (!user.is_superadmin && !user.permissions?.can_view_audit_logs && user.role !== "admin") {
      return { error: "Access denied to Audit Logs." };
    }
    const conditions: string[] = ["1=1"];
    const params: any[] = [];
    if (args?.entity) {
      conditions.push("entity ILIKE ?");
      params.push(`%${String(args.entity).trim()}%`);
    }
    if (args?.action) {
      conditions.push("action ILIKE ?");
      params.push(`%${String(args.action).trim()}%`);
    }
    if (args?.search) {
      const q = `%${String(args.search).trim()}%`;
      conditions.push("(details ILIKE ? OR userName ILIKE ?)");
      params.push(q, q);
    }
    const limit = Math.min(Math.max(1, Number(args?.limit) || 25), 100);
    const rows = (await db
      .prepare(
        `SELECT id, action, entity, entityId, details, userName, timestamp
         FROM audit_logs
         WHERE ${conditions.join(" AND ")}
         ORDER BY timestamp DESC
         LIMIT ?`
      )
      .all(...params, limit)) as any[];

    collectedTables.push({
      title: `Audit Logs (${rows.length})`,
      columns: ["timestamp", "userName", "action", "entity", "entityId", "details"],
      rows
    });
    return { count: rows.length, logs: rows };
  }

  if (toolName === "propose_create_customer") {
    if (!user.is_superadmin && !user.permissions?.can_create) {
      return { error: "Permission denied: you do not have create permission." };
    }
    const stage = ALLOWED_STAGES.includes(args?.pipeline_stage) ? args.pipeline_stage : "NewIntegration";
    if (!canAccessStage(user, stage)) {
      return { error: `Permission denied for stage ${stage}.` };
    }
    const customerName = String(args?.customer_name || "").replace(/\s+/g, " ").trim();
    if (!customerName) return { error: "customer_name is required." };

    const existingDup = (await db
      .prepare("SELECT id, pipeline_stage FROM customers WHERE LOWER(TRIM(customer_name)) = LOWER(?) AND deleted_at IS NULL LIMIT 1")
      .get(customerName)) as any;

    const status = stage === "SandboxToProduction" ? "Live" : String(args?.status || "Testing").trim();
    const today = new Date().toISOString().split("T")[0];
    const payload = {
      customer_name: customerName,
      pipeline_stage: stage,
      status,
      type: String(args?.type || "").trim(),
      sale_owner: String(args?.sale_owner || user.name || "").trim(),
      pro_account: String(args?.pro_account || "No").trim(),
      priority: String(args?.priority || "Med").trim(),
      content: String(args?.content || "").trim(),
      feedback_from_customer: String(args?.feedback_from_customer || "").trim(),
      next_follow_up_date: sanitizeDateInput(args?.next_follow_up_date),
      api_requests: Math.max(0, parseInt(String(args?.api_requests ?? 0), 10) || 0),
      is_silent: Boolean(args?.is_silent),
      create_date: today,
      last_update: today
    };

    const dupNote = existingDup ? ` (Note: "${customerName}" already exists as #${existingDup.id} in ${existingDup.pipeline_stage})` : "";
    const action: PendingAction = {
      id: crypto.randomUUID(),
      userId: user.id,
      userName: user.name,
      type: "create_customer",
      title: `Create Customer: ${payload.customer_name}`,
      summary: `Add new customer to ${payload.pipeline_stage} with status "${payload.status}".${dupNote}`,
      details: payload,
      payload,
      createdAt: Date.now()
    };
    pendingActions.set(action.id, action);
    collectedActions.push(action);

    return {
      status: "pending_confirmation",
      actionId: action.id,
      message: "Preview card created. Ask the user to click Confirm to save this customer."
    };
  }

  if (toolName === "propose_update_customer") {
    if (!user.is_superadmin && !user.permissions?.can_edit) {
      return { error: "Permission denied: you do not have edit permission." };
    }

    let current: any = null;
    if (args?.id) {
      current = await db.prepare("SELECT * FROM customers WHERE id = ? AND deleted_at IS NULL").get(Number(args.id));
    } else if (args?.customer_name) {
      const matches = (await db
        .prepare("SELECT * FROM customers WHERE customer_name ILIKE ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 5")
        .all(`%${String(args.customer_name).trim()}%`)) as any[];
      if (matches.length === 0) return { error: `No active customer found matching "${args.customer_name}".` };
      if (matches.length > 1) {
        const exact = matches.find(
          (m) => m.customer_name.toLowerCase() === String(args.customer_name).trim().toLowerCase()
        );
        if (exact) {
          current = exact;
        } else {
          return {
            error: "Multiple customers matched. Please specify which customer ID to update.",
            matches: matches.map((m) => ({ id: m.id, customer_name: m.customer_name, pipeline_stage: m.pipeline_stage }))
          };
        }
      } else {
        current = matches[0];
      }
    } else {
      return { error: "Please provide customer id or customer_name." };
    }

    if (!current) return { error: "Customer record not found." };
    if (!canAccessStage(user, current.pipeline_stage)) {
      return { error: `Access denied to customer in stage ${current.pipeline_stage}.` };
    }

    const nextStage = args?.pipeline_stage && ALLOWED_STAGES.includes(args.pipeline_stage)
      ? args.pipeline_stage
      : current.pipeline_stage;

    if (nextStage !== current.pipeline_stage) {
      if (!user.is_superadmin && !user.permissions?.can_move) {
        return { error: "Permission denied: you do not have permission to move pipeline stages." };
      }
      if (!canAccessStage(user, nextStage)) {
        return { error: `Permission denied for target stage ${nextStage}.` };
      }
    }

    const updates: Record<string, any> = {};
    if (args?.new_customer_name) updates.customer_name = String(args.new_customer_name).trim();
    if (nextStage !== current.pipeline_stage) updates.pipeline_stage = nextStage;
    if (nextStage === "SandboxToProduction") {
      updates.status = "Live";
    } else if (args?.status !== undefined) {
      updates.status = String(args.status).trim();
    }
    if (args?.feedback_from_customer !== undefined) updates.feedback_from_customer = String(args.feedback_from_customer);
    if (args?.sale_owner !== undefined) updates.sale_owner = String(args.sale_owner);
    if (args?.sale_updated !== undefined) updates.sale_updated = String(args.sale_updated);
    if (args?.pro_account !== undefined) updates.pro_account = String(args.pro_account);
    if (args?.priority !== undefined) updates.priority = String(args.priority);
    if (args?.other !== undefined) updates.other = String(args.other);
    if (args?.next_follow_up_date !== undefined) updates.next_follow_up_date = sanitizeDateInput(args.next_follow_up_date);
    if (args?.date_to_production !== undefined) updates.date_to_production = sanitizeDateInput(args.date_to_production);
    if (args?.date_have_traffic !== undefined) updates.date_have_traffic = sanitizeDateInput(args.date_have_traffic);
    if (args?.api_requests !== undefined) {
      updates.api_requests = Math.max(0, parseInt(String(args.api_requests), 10) || 0);
    }
    if (args?.is_silent !== undefined) updates.is_silent = Boolean(args.is_silent);

    if (Object.keys(updates).length === 0) {
      return { error: "No changed fields provided to update." };
    }

    const diff = Object.entries(updates).map(([field, after]) => ({
      field,
      before: current[field] ?? null,
      after
    }));

    const action: PendingAction = {
      id: crypto.randomUUID(),
      userId: user.id,
      userName: user.name,
      type: "update_customer",
      title: `Update Customer #${current.id}: ${current.customer_name}`,
      summary: `${diff.length} field(s) will be updated.`,
      details: { id: current.id, customer_name: current.customer_name },
      diff,
      payload: {
        id: current.id,
        customer_name: current.customer_name,
        previousStage: current.pipeline_stage,
        updates
      },
      createdAt: Date.now()
    };
    pendingActions.set(action.id, action);
    collectedActions.push(action);

    return {
      status: "pending_confirmation",
      actionId: action.id,
      diff,
      message: "Update preview prepared. Ask the user to click Confirm to apply changes."
    };
  }

  if (toolName === "propose_soft_delete_records") {
    if (!user.is_superadmin && !user.permissions?.can_delete) {
      return { error: "Permission denied: you do not have delete permission." };
    }
    const table = args?.table;
    if (!["customers", "internal_reports", "kpi_records"].includes(table)) {
      return { error: "Deletion is only allowed for customers, internal_reports, or kpi_records." };
    }
    const rawIds: number[] = Array.isArray(args?.ids)
      ? Array.from(new Set(args.ids.map((n: any) => Number(n)).filter((n: number) => Number.isInteger(n) && n > 0)))
      : [];

    if (rawIds.length === 0) {
      return { error: "At least 1 specific numeric record ID is required." };
    }
    if (rawIds.length > MAX_SOFT_DELETE_IDS) {
      return {
        error: `Safety guardrail: Bulk delete is blocked. Maximum ${MAX_SOFT_DELETE_IDS} records can be soft-deleted per confirmation.`
      };
    }

    const placeholders = rawIds.map(() => "?").join(", ");
    let rows: any[] = [];
    if (table === "customers") {
      rows = (await db
        .prepare(`SELECT id, customer_name as label, pipeline_stage FROM customers WHERE id IN (${placeholders}) AND deleted_at IS NULL`)
        .all(...rawIds)) as any[];
      for (const r of rows) {
        if (!canAccessStage(user, r.pipeline_stage)) {
          return { error: `Permission denied for customer #${r.id} in stage ${r.pipeline_stage}.` };
        }
      }
    } else if (table === "internal_reports") {
      rows = (await db
        .prepare(`SELECT id, COALESCE(action_tasks, CAST(date AS TEXT)) as label FROM internal_reports WHERE id IN (${placeholders}) AND deleted_at IS NULL`)
        .all(...rawIds)) as any[];
    } else if (table === "kpi_records") {
      rows = (await db
        .prepare(`SELECT id, COALESCE(company, problem) as label FROM kpi_records WHERE id IN (${placeholders}) AND deleted_at IS NULL`)
        .all(...rawIds)) as any[];
    }

    if (rows.length === 0) {
      return { error: "No matching active records found for those IDs." };
    }

    const action: PendingAction = {
      id: crypto.randomUUID(),
      userId: user.id,
      userName: user.name,
      type: "soft_delete",
      title: `Move ${rows.length} record(s) from ${table} to Trash`,
      summary: "Records will be soft-deleted (recoverable from Trash) and logged to Audit Logs.",
      details: { table },
      records: rows.map((r) => ({ id: r.id, label: String(r.label || `#${r.id}`) })),
      payload: { table, ids: rows.map((r) => r.id) },
      createdAt: Date.now()
    };
    pendingActions.set(action.id, action);
    collectedActions.push(action);

    return {
      status: "pending_confirmation",
      actionId: action.id,
      records: action.records,
      message: "Soft-delete preview prepared. Ask the user to click Confirm."
    };
  }

  if (toolName === "propose_create_report") {
    const target = args?.target;
    const today = new Date().toISOString().split("T")[0];

    if (target === "internal_reports") {
      if (!user.is_superadmin && !user.permissions?.can_view_internal_reports) {
        return { error: "Permission denied for Internal Reports." };
      }
      const payload = {
        date: sanitizeDateInput(args?.date) || today,
        action_tasks: String(args?.action_tasks || "").trim(),
        result: String(args?.result || "").trim()
      };
      if (!payload.action_tasks) return { error: "action_tasks is required for internal_reports." };

      const action: PendingAction = {
        id: crypto.randomUUID(),
        userId: user.id,
        userName: user.name,
        type: "create_internal_report",
        title: `Add Internal Report (${payload.date})`,
        summary: payload.action_tasks,
        details: payload,
        payload,
        createdAt: Date.now()
      };
      pendingActions.set(action.id, action);
      collectedActions.push(action);
      return { status: "pending_confirmation", actionId: action.id };
    }

    if (target === "kpi_records") {
      if (!user.is_superadmin && !user.permissions?.can_view_kpi) {
        return { error: "Permission denied for KPI records." };
      }
      const payload = {
        create_date: sanitizeDateInput(args?.date) || today,
        company: String(args?.company || "").trim(),
        contact_name: String(args?.contact_name || "").trim(),
        contact_by: String(args?.contact_by || "Telegram").trim(),
        problem: String(args?.problem || "").trim(),
        problem_type: String(args?.problem_type || "Support").trim(),
        response_time: String(args?.response_time || "5mn").trim(),
        resolve_time: String(args?.resolve_time || "15mn").trim(),
        solution: String(args?.solution || "").trim(),
        resolved_same_day: args?.resolved_same_day === "N" ? "N" : "Y"
      };
      if (!payload.company || !payload.problem) {
        return { error: "company and problem are required for kpi_records." };
      }

      const action: PendingAction = {
        id: crypto.randomUUID(),
        userId: user.id,
        userName: user.name,
        type: "create_kpi",
        title: `Add KPI Record (${payload.company})`,
        summary: payload.problem,
        details: payload,
        payload,
        createdAt: Date.now()
      };
      pendingActions.set(action.id, action);
      collectedActions.push(action);
      return { status: "pending_confirmation", actionId: action.id };
    }

    return { error: "Invalid target table." };
  }

  return { error: `Unknown tool: ${toolName}` };
}

router.get("/status", authenticate, async (req: any, res) => {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const response = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: controller.signal });
    clearTimeout(timer);

    if (!response.ok) {
      return res.json({
        connected: false,
        defaultModel: DEFAULT_OLLAMA_MODEL,
        models: [],
        error: `Ollama responded with status ${response.status}`
      });
    }
    const data = (await response.json()) as any;
    const models = Array.isArray(data?.models) ? data.models.map((m: any) => m.name) : [];
    res.json({
      connected: true,
      defaultModel: models.includes(DEFAULT_OLLAMA_MODEL) ? DEFAULT_OLLAMA_MODEL : (models[0] || DEFAULT_OLLAMA_MODEL),
      models
    });
  } catch (err: any) {
    res.json({
      connected: false,
      defaultModel: DEFAULT_OLLAMA_MODEL,
      models: [],
      error: err?.name === "AbortError" ? "Connection to local Ollama timed out" : "Local Ollama is not running or unreachable"
    });
  }
});

function buildDeterministicReadSummary(toolCallsSummary: Array<{ name: string; result: any }>): string {
  const parts: string[] = [];
  for (const item of toolCallsSummary) {
    const r = item.result;
    if (!r || r.error) {
      if (r?.error) parts.push(r.error);
      continue;
    }
    if (item.name === "query_customers") {
      const stageDesc = Object.entries(r.byStage || {})
        .map(([k, v]) => `${k}: ${v}`)
        .join(", ");
      const statusDesc = Object.entries(r.byStatus || {})
        .map(([k, v]) => `${k}: ${v}`)
        .join(", ");
      const extra: string[] = [];
      if (stageDesc) extra.push(stageDesc);
      if (statusDesc) extra.push(`Status (${statusDesc})`);
      extra.push(`Silent: ${r.silentCount ?? 0}`);
      if ((r.totalApiRequests ?? 0) > 0) extra.push(`API Requests: ${Number(r.totalApiRequests).toLocaleString()}`);
      parts.push(`Found ${r.totalMatched ?? 0} customer(s)${extra.length ? ` — ${extra.join(" · ")}` : ""}.`);
    } else if (item.name === "get_ytd_and_pipeline_summary") {
      if (r.view === "stages") {
        const stg = (r.stageCounts || []).map((s: any) => `${s.stage}: ${s.total}`).join(" · ");
        parts.push(`Active pipeline stages: ${stg}.`);
      } else {
        const y = r.ytdTotals || {};
        parts.push(
          `YTD (${r.periodStart} to ${r.periodEnd}): ${y.totalRequest ?? 0} Total Requests — ${y.waitingStart ?? 0} Waiting Start, ${y.activeWorking ?? 0} Active Working, ${y.goSilent ?? 0} Go Silent, ${y.complete ?? 0} Complete (${y.live ?? 0} Live, ${y.pending ?? 0} Pending, ${y.canceled ?? 0} Canceled).`
        );
      }
    } else if (item.name === "query_reports_and_kpi") {
      parts.push(`Found ${r.count ?? 0} record(s).`);
    } else if (item.name === "query_sms_logs") {
      if (Array.isArray(r.summary)) {
        const totalMsgs = r.summary.reduce((acc: number, row: any) => acc + (Number(row.messages) || 0), 0);
        const totalParts = r.summary.reduce((acc: number, row: any) => acc + (Number(row.total_parts) || 0), 0);
        parts.push(`SMS summary across ${r.summary.length} group(s): ${totalMsgs.toLocaleString()} messages, ${totalParts.toLocaleString()} total parts.`);
      } else {
        parts.push(`Found ${r.count ?? 0} SMS log record(s).`);
      }
    } else if (item.name === "query_audit_logs") {
      parts.push(`Found ${r.count ?? 0} audit log entry(ies).`);
    }
  }
  return parts.join(" ");
}

function parseCreateCustomerFromText(prompt: string): Record<string, any> | null {
  const normalized = prompt.replace(/[\t\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  const lower = normalized.toLowerCase();

  // Only match clear create/add customer requests
  const looksLikeCreateCustomer =
    /\b(create|add|insert|register|make)\b.{0,28}\b(new\s+)?customer\b/i.test(normalized) ||
    /\bnew\s+customer\b/i.test(normalized);
  if (!looksLikeCreateCustomer) return null;

  // Avoid catching questions about customers
  if (/\b(how many|list|show|find|get|count|who|which)\b/i.test(lower.slice(0, 30))) {
    return null;
  }

  let customerName = "";

  // 1. Prefer explicit quoted name or @account handle
  const explicitNameMatch =
    /(?:customer\s*name|name)\s*[:=\-]?\s*(?:"([^"]+)"|'([^']+)'|([^\s,;|]+@[^\s,;|]+)|([^,;|]+?)(?=\s*(?:,|;|\b(?:mobile\s*app|web|api|smpp|type|sale|owner|under|note|notes|content|status|stage|pipeline|priority|in\s+new\s+integration|please)\b|$)))/i.exec(
      normalized
    );
  if (explicitNameMatch) {
    customerName = (explicitNameMatch[1] || explicitNameMatch[2] || explicitNameMatch[3] || explicitNameMatch[4] || "").trim();
  }

  // 2. Fallback: look right after "create/add (new) customer"
  if (!customerName) {
    const afterKeyword =
      /(?:create|add|insert|register|make)\s+(?:a\s+)?(?:new\s+)?customer\s+(?:called|named)?\s*[:=\-]?\s*(?:"([^"]+)"|'([^']+)'|([^\s,;|]+@[^\s,;|]+)|([^,;|]+?)(?=\s*(?:,|;|\b(?:mobile\s*app|web|api|smpp|type|sale|owner|under|note|notes|content|status|stage|pipeline|priority|in\s+new\s+integration|please)\b|$)))/i.exec(
        normalized
      );
    if (afterKeyword) {
      customerName = (afterKeyword[1] || afterKeyword[2] || afterKeyword[3] || afterKeyword[4] || "").trim();
    }
  }

  // 3. Fallback: any email/handle-like token (e.g. telakhmer_sms@apitest)
  if (!customerName) {
    const handleMatch = /\b([a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+)\b/.exec(normalized);
    if (handleMatch) {
      customerName = handleMatch[1].trim();
    }
  }

  customerName = customerName.replace(/^[:=\-\s]+|[,;:\s]+$/g, "").trim();
  if (!customerName) return null;

  // Type extraction
  let type = "";
  const explicitType = /\btype\s*[:=\-]?\s*([^,;|]+?)(?=\s*(?:,|;|\b(?:sale|owner|note|notes|status|stage|pipeline|priority|please)\b|$))/i.exec(normalized);
  if (explicitType?.[1]) {
    type = explicitType[1].trim();
  } else if (/\bmobile\s*app\b/i.test(normalized)) {
    type = "Mobile App";
  } else if (/\bsmpp\b/i.test(normalized)) {
    type = "SMPP";
  } else if (/\bweb\s*(app|portal)?\b/i.test(normalized)) {
    type = "Web";
  } else if (/\bapi\b/i.test(normalized)) {
    type = "API";
  }

  // Sale owner extraction ("sale under Sreyroth", "sale owner: Sreyroth", "sale: Sreyroth")
  let saleOwner = "";
  const saleMatch =
    /\b(?:sale\s*owner|sale\s*under|sales?\s*person|sale|owner)\s*[:=\-]?\s*(?:under\s+)?([a-zA-Z0-9._-]+(?:\s+[a-zA-Z0-9._-]+)?)(?=\s*(?:,|;|\b(?:note|notes|content|feedback|status|stage|pipeline|priority|type|pro|silent|please)\b|$))/i.exec(
      normalized
    );
  if (saleMatch?.[1]) {
    saleOwner = saleMatch[1].trim();
  }

  // Pipeline stage extraction (explicit stage phrases take priority over words inside notes)
  let pipelineStage: string = "NewIntegration";
  if (/(?:\bin\b|\bstage\b|\bto\b|\bpipeline\b)\s*[:=\-]?\s*new\s*integration|\bnewintegration\b/i.test(normalized)) {
    pipelineStage = "NewIntegration";
  } else if (/(?:\bin\b|\bstage\b|\bto\b|\bpipeline\b)\s*[:=\-]?\s*(?:sandbox\s*to\s*production|sandboxtoproduction)\b/i.test(normalized)) {
    pipelineStage = "SandboxToProduction";
  } else if (/(?:\bin\b|\bstage\b|\bto\b|\bpipeline\b)\s*[:=\-]?\s*delay(?:ed)?\b/i.test(normalized)) {
    pipelineStage = "Delay";
  } else if (/(?:\bin\b|\bstage\b|\bto\b|\bpipeline\b)\s*[:=\-]?\s*lost\b/i.test(normalized)) {
    pipelineStage = "Lost";
  } else if (/(?:\bin\b|\bstage\b|\bto\b|\bpipeline\b)\s*[:=\-]?\s*expired\b/i.test(normalized)) {
    pipelineStage = "Expired";
  } else if (/(?:\bin\b|\bstage\b|\bto\b|\bpipeline\b)\s*[:=\-]?\s*smpp\b/i.test(normalized)) {
    pipelineStage = "SMPP";
  }

  // Note / content extraction
  let content = "";
  const noteMatch =
    /\b(?:note|notes|content|remark|remarks|description|feedback)\s*[:=\-]?\s*(.+?)(?=\s*(?:please\s+(?:make|put|add|set|create|keep)|,\s*(?:sale|status|stage|pipeline|type|priority|pro|silent)\b|$))/i.exec(
      normalized
    );
  if (noteMatch?.[1]) {
    content = noteMatch[1].replace(/[,;\s]+$/g, "").trim();
  }

  // Status extraction
  let status = "Testing";
  const explicitStatus = /\bstatus\s*[:=\-]?\s*(Testing|Completed|Not yet|Lost|Delay|Production|Live)\b/i.exec(normalized);
  if (pipelineStage === "SandboxToProduction") {
    status = "Live";
  } else if (explicitStatus?.[1]) {
    const rawS = explicitStatus[1].toLowerCase();
    const map: Record<string, string> = {
      testing: "Testing",
      completed: "Completed",
      "not yet": "Not yet",
      lost: "Lost",
      delay: "Delay",
      production: "Production",
      live: "Live"
    };
    status = map[rawS] || explicitStatus[1];
  } else if (/\bcompleted\b/i.test(content || normalized)) {
    status = "Completed";
  } else if (/\bnot\s*yet\b/i.test(content || normalized)) {
    status = "Not yet";
  }

  const isSilent = /\b(is\s*silent|go\s*silent|silent\s*:\s*true)\b/i.test(normalized) && !/\bnot\s*silent\b/i.test(normalized);
  let priority = "Med";
  if (/\bpriority\s*[:=\-]?\s*high\b/i.test(normalized)) priority = "High";
  else if (/\bpriority\s*[:=\-]?\s*low\b/i.test(normalized)) priority = "Low";

  const proAccount = /\bpro\s*(?:account)?\s*[:=\-]?\s*yes\b/i.test(normalized) ? "Yes" : "No";

  return {
    customer_name: customerName,
    pipeline_stage: pipelineStage,
    status,
    type,
    sale_owner: saleOwner,
    content,
    priority,
    pro_account: proAccount,
    is_silent: isSilent
  };
}

function getLatestPendingActionForUser(userId: number): PendingAction | null {
  let latest: PendingAction | null = null;
  for (const act of pendingActions.values()) {
    if (act.userId === userId) {
      if (!latest || act.createdAt > latest.createdAt) {
        latest = act;
      }
    }
  }
  return latest;
}

async function executeConfirmedAction(action: PendingAction, user: any, clientIp: string): Promise<string> {
  let resultMessage = "";

  if (action.type === "create_customer") {
    if (!user.is_superadmin && !user.permissions?.can_create) {
      throw Object.assign(new Error("Create permission denied."), { statusCode: 403 });
    }
    const p = action.payload;
    const stmt = db.prepare(`
      INSERT INTO customers (
        create_date, customer_name, type, content, feedback_from_customer,
        last_update, status, pro_account, sale_owner, pipeline_stage, priority,
        next_follow_up_date, api_requests, is_silent, is_imported, stage_updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, false, ?)
    `);
    const ins = await stmt.run(
      p.create_date,
      p.customer_name,
      p.type,
      p.content,
      p.feedback_from_customer,
      p.last_update,
      p.status,
      p.pro_account,
      p.sale_owner,
      p.pipeline_stage,
      p.priority,
      p.next_follow_up_date,
      p.api_requests,
      p.is_silent,
      new Date().toISOString()
    );
    logAction(
      "create",
      "customer",
      String(ins.lastInsertRowid),
      `Local AI created customer: ${p.customer_name} (${p.pipeline_stage})`,
      user.id,
      user.name,
      clientIp
    );
    resultMessage = `Created customer "${p.customer_name}" (#${ins.lastInsertRowid}) in ${p.pipeline_stage} with status "${p.status}".`;
  } else if (action.type === "update_customer") {
    if (!user.is_superadmin && !user.permissions?.can_edit) {
      throw Object.assign(new Error("Edit permission denied."), { statusCode: 403 });
    }
    const { id, customer_name, previousStage, updates } = action.payload;
    const allowedUpdateKeys = [
      "customer_name", "pipeline_stage", "status", "feedback_from_customer",
      "sale_owner", "sale_updated", "pro_account", "priority", "other",
      "next_follow_up_date", "date_to_production", "date_have_traffic",
      "api_requests", "is_silent"
    ];
    const setParts: string[] = [];
    const values: any[] = [];
    let idx = 1;
    for (const [k, v] of Object.entries(updates)) {
      if (!allowedUpdateKeys.includes(k)) continue;
      setParts.push(`${k} = $${idx++}`);
      values.push(v);
    }
    setParts.push(`last_update = $${idx++}`);
    values.push(new Date().toISOString().split("T")[0]);

    if (updates.pipeline_stage && updates.pipeline_stage !== previousStage) {
      setParts.push(`stage_updated_at = $${idx++}`);
      values.push(new Date().toISOString());
    }
    values.push(id);

    await pool.query(
      `UPDATE customers SET ${setParts.join(", ")} WHERE id = $${idx} AND deleted_at IS NULL`,
      values
    );
    logAction(
      updates.pipeline_stage && updates.pipeline_stage !== previousStage ? "move" : "update",
      "customer",
      String(id),
      `Local AI updated customer ${customer_name}: ${action.diff?.map((d) => `${d.field}=${d.after}`).join(", ")}`,
      user.id,
      user.name,
      clientIp
    );
    resultMessage = `Updated customer "${customer_name}" (#${id}).`;
  } else if (action.type === "soft_delete") {
    if (!user.is_superadmin && !user.permissions?.can_delete) {
      throw Object.assign(new Error("Delete permission denied."), { statusCode: 403 });
    }
    const { table, ids } = action.payload;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_SOFT_DELETE_IDS) {
      throw Object.assign(new Error("Invalid soft-delete batch size."), { statusCode: 400 });
    }
    const placeholders = ids.map((_: any, i: number) => `$${i + 1}`).join(", ");
    if (table === "customers") {
      await pool.query(`UPDATE customers SET deleted_at = CURRENT_TIMESTAMP WHERE id IN (${placeholders})`, ids);
      logAction("delete", "customer", ids.join(","), `Local AI soft-deleted customer(s): ${ids.join(",")}`, user.id, user.name, clientIp);
    } else if (table === "internal_reports") {
      await pool.query(`UPDATE internal_reports SET deleted_at = CURRENT_TIMESTAMP WHERE id IN (${placeholders})`, ids);
      logAction("delete", "internal_report", ids.join(","), `Local AI soft-deleted internal report(s): ${ids.join(",")}`, user.id, user.name, clientIp);
    } else if (table === "kpi_records") {
      await pool.query(`UPDATE kpi_records SET deleted_at = CURRENT_TIMESTAMP WHERE id IN (${placeholders})`, ids);
      logAction("delete", "kpi", ids.join(","), `Local AI soft-deleted KPI record(s): ${ids.join(",")}`, user.id, user.name, clientIp);
    }
    resultMessage = `Moved ${ids.length} record(s) from ${table} to Trash.`;
  } else if (action.type === "create_internal_report") {
    const p = action.payload;
    const ins = await db
      .prepare("INSERT INTO internal_reports (date, action_tasks, result) VALUES (?, ?, ?)")
      .run(p.date, p.action_tasks, p.result);
    logAction("create", "internal_report", String(ins.lastInsertRowid), `Local AI created internal report (${p.date})`, user.id, user.name, clientIp);
    resultMessage = `Created Internal Report #${ins.lastInsertRowid}.`;
  } else if (action.type === "create_kpi") {
    const p = action.payload;
    const ins = await db
      .prepare(
        `INSERT INTO kpi_records (
          create_date, company, contact_name, contact_by, problem, problem_type,
          response_time, resolve_time, solution, resolved_same_day
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        p.create_date, p.company, p.contact_name, p.contact_by, p.problem,
        p.problem_type, p.response_time, p.resolve_time, p.solution, p.resolved_same_day
      );
    logAction("create", "kpi", String(ins.lastInsertRowid), `Local AI created KPI record for ${p.company}`, user.id, user.name, clientIp);
    resultMessage = `Created KPI record #${ins.lastInsertRowid} for "${p.company}".`;
  }

  pendingActions.delete(action.id);
  return resultMessage;
}

function selectToolsForPrompt(prompt: string) {
  const lower = prompt.toLowerCase();
  if (/\b(create|add|insert|register|new)\b.{0,24}\bcustomer\b/i.test(lower)) {
    return OLLAMA_TOOLS.filter((t) => ["propose_create_customer", "query_customers"].includes(t.function.name));
  }
  if (/\b(update|edit|change|move|mark|tick|untick|set)\b/i.test(lower)) {
    return OLLAMA_TOOLS.filter((t) => ["query_customers", "propose_update_customer"].includes(t.function.name));
  }
  if (/\b(delete|remove|trash|drop)\b/i.test(lower)) {
    return OLLAMA_TOOLS.filter((t) => ["query_customers", "propose_soft_delete_records"].includes(t.function.name));
  }
  if (/\b(internal\s*report|kpi)\b/i.test(lower)) {
    return OLLAMA_TOOLS.filter((t) => ["query_reports_and_kpi", "propose_create_report"].includes(t.function.name));
  }
  if (/\bsms\b/i.test(lower)) {
    return OLLAMA_TOOLS.filter((t) => t.function.name === "query_sms_logs");
  }
  if (/\baudit\b/i.test(lower)) {
    return OLLAMA_TOOLS.filter((t) => t.function.name === "query_audit_logs");
  }
  if (/\b(ytd|summary|pipeline|stage)\b/i.test(lower)) {
    return OLLAMA_TOOLS.filter((t) => ["get_ytd_and_pipeline_summary", "query_customers"].includes(t.function.name));
  }
  return OLLAMA_TOOLS;
}

async function tryFastReadPath(
  prompt: string,
  user: any,
  collectedTables: any[],
  collectedActions: PendingAction[]
): Promise<string | null> {
  const raw = prompt.trim();
  const lower = raw.toLowerCase();

  // 1. Instant greeting
  if (/^(hi|hello|hey|good\s*(morning|afternoon|evening)|thanks|thank you|ok|okay)[!.,\s]*$/i.test(raw)) {
    return `Hello ${user.name}! Ask me to check YTD totals, filter customers, summarize SMS logs, or create/update records.`;
  }

  // 1b. Fast deterministic create customer (returns real Confirm card instantly without waiting on 1.7B tool calling)
  const parsedCreate = parseCreateCustomerFromText(raw);
  if (parsedCreate) {
    const res = await executeTool("propose_create_customer", parsedCreate, user, collectedTables, collectedActions);
    if (res?.error) return res.error;
    return `Prepared new customer "${parsedCreate.customer_name}" (${parsedCreate.pipeline_stage}, status: ${parsedCreate.status}). Review the card below and click Confirm (or reply "Confirm") to save to PostgreSQL.`;
  }

  // Skip fast-path if prompt asks for mutations or complex analysis
  if (/\b(create|add|new customer|update|edit|change|move|delete|remove|drop|set|mark|tick|untick|why|explain|analyze|compare|recommend|suggest|write|draft)\b/i.test(lower)) {
    return null;
  }

  // 2. YTD summary
  if (/\b(ytd|year[\s-]*to[\s-]*date|total request)\b/i.test(lower)) {
    const mode = /\b(closed|last month|nov)\b/i.test(lower) ? "closed_month" : "ytd_today";
    const res = await executeTool("get_ytd_and_pipeline_summary", { mode, view: "ytd" }, user, collectedTables, collectedActions);
    return buildDeterministicReadSummary([{ name: "get_ytd_and_pipeline_summary", result: res }]);
  }

  // 3. Stage counts summary
  if (/\b(stage\s*(count|total|summary)|pipeline\s*stage)\b/i.test(lower)) {
    const res = await executeTool("get_ytd_and_pipeline_summary", { view: "stages" }, user, collectedTables, collectedActions);
    return buildDeterministicReadSummary([{ name: "get_ytd_and_pipeline_summary", result: res }]);
  }

  // 4. SMS summary
  if (/\bsms\b/i.test(lower)) {
    const mode = /\bsender\b/i.test(lower) ? "summary_by_sender" : /\b(route|summary|traffic)\b/i.test(lower) ? "summary_by_route" : "list";
    const res = await executeTool("query_sms_logs", { mode }, user, collectedTables, collectedActions);
    return buildDeterministicReadSummary([{ name: "query_sms_logs", result: res }]);
  }

  // 5. Direct customer filters (Go Silent, overdue follow-up, or stage/status lookup)
  let stage: string | undefined;
  if (/\b(new\s*integration|newintegration)\b/i.test(lower)) stage = "NewIntegration";
  else if (/\b(sandbox|production)\b/i.test(lower)) stage = "SandboxToProduction";
  else if (/\bdelay(ed)?\b/i.test(lower)) stage = "Delay";
  else if (/\blost\b/i.test(lower)) stage = "Lost";
  else if (/\bexpired\b/i.test(lower)) stage = "Expired";
  else if (/\bsmpp\b/i.test(lower)) stage = "SMPP";

  let status: string | undefined;
  if (/\btesting\b/i.test(lower)) status = "Testing";
  else if (/\bcompleted?\b/i.test(lower)) status = "Completed";
  else if (/\bnot\s*yet\b/i.test(lower)) status = "Not yet";
  else if (/\blive\b/i.test(lower)) status = "Live";

  const isSilentOnly = /\b(go\s*silent|silent)\b/i.test(lower) && !/\bnot\s*silent\b/i.test(lower);
  const isOverdue = /\b(overdue|follow[\s-]*up)\b/i.test(lower);

  const looksLikeSimpleFilter =
    (isSilentOnly || isOverdue || Boolean(stage) || Boolean(status)) &&
    !/\b(named|called|company|for customer|audit|kpi|report|search)\b/i.test(lower) &&
    raw.length <= 120;

  if (looksLikeSimpleFilter) {
    const args: any = { limit: 100 };
    if (stage) args.pipeline_stage = stage;
    if (status) args.status = status;
    if (isSilentOnly) args.is_silent = true;
    if (isOverdue) args.overdue_follow_up = true;
    const res = await executeTool("query_customers", args, user, collectedTables, collectedActions);
    return buildDeterministicReadSummary([{ name: "query_customers", result: res }]);
  }

  return null;
}

router.post("/chat", authenticate, async (req: any, res) => {
  cleanupExpiredActions();
  const startedAt = Date.now();
  try {
    const { messages, model } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "messages array is required." });
    }

    const chosenModel = typeof model === "string" && /^[a-zA-Z0-9._:-]+$/.test(model)
      ? model
      : DEFAULT_OLLAMA_MODEL;

    const sanitizedHistory = messages
      .slice(-8)
      .filter((m: any) => m && ["user", "assistant"].includes(m.role) && typeof m.content === "string")
      .map((m: any) => ({ role: m.role, content: m.content }));

    const lastUserMessage = [...sanitizedHistory].reverse().find((m) => m.role === "user")?.content || "";
    const collectedTables: any[] = [];
    const collectedActions: PendingAction[] = [];

    // Handle chat-text confirmation/cancellation for a pending action (e.g. "Yes please create", "Confirm")
    const isConfirmText = /^(yes|yes\s+please(\s+create|\s+update|\s+save|\s+do\s+it)?|confirm(\s+create\s+customer|\s+update|\s+create)?|proceed|apply|save\s+it|go\s+ahead)[!.,\s]*$/i.test(lastUserMessage.trim());
    const isCancelText = /^(no|cancel|never\s*mind|stop|abort)[!.,\s]*$/i.test(lastUserMessage.trim());

    if (isConfirmText || isCancelText) {
      const pending = getLatestPendingActionForUser(req.user.id);
      if (pending) {
        if (isCancelText) {
          pendingActions.delete(pending.id);
          return res.json({
            reply: `Cancelled "${pending.title}". No changes were saved.`,
            durationMs: Date.now() - startedAt,
            tables: [],
            pendingActions: [],
            cancelledActionIds: [pending.id]
          });
        }
        if (pending.type === "soft_delete") {
          return res.json({
            reply: "For safety, please click the Confirm button directly on the Trash card above to confirm deletion.",
            durationMs: Date.now() - startedAt,
            tables: [],
            pendingActions: []
          });
        }
        const resultMessage = await executeConfirmedAction(pending, req.user, getClientIp(req));
        return res.json({
          reply: resultMessage,
          durationMs: Date.now() - startedAt,
          tables: [],
          pendingActions: [],
          confirmedActionIds: [pending.id]
        });
      }

      // If no pending action existed in memory, recover prior create-customer message from chat history
      if (isConfirmText) {
        const priorCreateMsg = [...sanitizedHistory]
          .reverse()
          .slice(1)
          .find((m) => m.role === "user" && parseCreateCustomerFromText(m.content));
        if (priorCreateMsg) {
          const parsed = parseCreateCustomerFromText(priorCreateMsg.content)!;
          const toolRes = await executeTool("propose_create_customer", parsed, req.user, collectedTables, collectedActions);
          if (toolRes?.error) {
            return res.json({ reply: toolRes.error, durationMs: Date.now() - startedAt, tables: [], pendingActions: [] });
          }
          return res.json({
            reply: `Prepared "${parsed.customer_name}" (${parsed.pipeline_stage}, status: ${parsed.status}). Click Confirm below to save it to PostgreSQL.`,
            durationMs: Date.now() - startedAt,
            tables: [],
            pendingActions: collectedActions.map((a) => ({
              id: a.id,
              type: a.type,
              title: a.title,
              summary: a.summary,
              details: a.details,
              diff: a.diff,
              records: a.records
            }))
          });
        }
      }
    }

    // Fast deterministic read/create path
    const fastReply = await tryFastReadPath(lastUserMessage, req.user, collectedTables, collectedActions);
    if (fastReply !== null) {
      return res.json({
        reply: fastReply,
        durationMs: Date.now() - startedAt,
        tables: collectedTables.slice(0, 1),
        pendingActions: collectedActions.map((a) => ({
          id: a.id,
          type: a.type,
          title: a.title,
          summary: a.summary,
          details: a.details,
          diff: a.diff,
          records: a.records
        }))
      });
    }

    const todayStr = new Date().toISOString().split("T")[0];
    const systemPrompt = {
      role: "system",
      content: `Offline PostgreSQL assistant. Today: ${todayStr}. User: ${req.user.name} (${req.user.role}).
Rules:
1. Always call a tool for database lookups or changes. Never pretend to create/update/query in plain text without calling a tool.
2. When a table is returned, write ONLY 1 short plain summary sentence. Never repeat table rows as text. Never use **, __, #, "Title:", or "Label:".
3. For create/update/move/soft-delete, call propose_* so a Confirm card is shown.`
    };

    const conversation: any[] = [systemPrompt, ...sanitizedHistory];
    const scopedTools = selectToolsForPrompt(lastUserMessage);
    let finalReply = "";
    const maxRounds = 3;
    const needsOpenAnalysis = /\b(why|explain|analyze|compare|recommend|suggest|how)\b/i.test(lastUserMessage);

    const cleanReplyText = (raw: string) =>
      raw
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .replace(/\*\*/g, "")
        .replace(/__/g, "")
        .replace(/^#{1,6}\s+/gm, "")
        .replace(/^(Title|Label)\s*:\s*/gim, "")
        .trim();

    for (let round = 0; round < maxRounds; round++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90000);

      const ollamaRes = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model: chosenModel,
          messages: conversation,
          tools: scopedTools,
          stream: false,
          keep_alive: "30m",
          ...(chosenModel.toLowerCase().includes("qwen3") ? { think: false } : {}),
          options: { temperature: 0, num_ctx: 2048, num_predict: 220 }
        })
      });
      clearTimeout(timer);

      if (!ollamaRes.ok) {
        const errText = await ollamaRes.text();
        return res.status(502).json({
          error: `Local Ollama error (${ollamaRes.status}): ${errText || "Check that your model supports tool calling (e.g., qwen3:1.7b or qwen2.5:7b)."}`
        });
      }

      const data = (await ollamaRes.json()) as any;
      const assistantMsg = data?.message;
      if (!assistantMsg) {
        return res.status(502).json({ error: "Empty response from local Ollama." });
      }

      conversation.push(assistantMsg);

      const toolCalls = assistantMsg.tool_calls;
      if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
        finalReply = cleanReplyText(String(assistantMsg.content || ""));
        break;
      }

      const readToolSummaries: Array<{ name: string; result: any }> = [];
      for (const tc of toolCalls) {
        const fnName = tc?.function?.name;
        let fnArgs: any = tc?.function?.arguments || {};
        if (typeof fnArgs === "string") {
          try {
            fnArgs = JSON.parse(fnArgs);
          } catch {
            fnArgs = {};
          }
        }
        const toolResult = await executeTool(fnName, fnArgs, req.user, collectedTables, collectedActions);
        if (!String(fnName || "").startsWith("propose_")) {
          readToolSummaries.push({ name: fnName, result: toolResult });
        }
        conversation.push({
          role: "tool",
          content: JSON.stringify(toolResult)
        });
      }

      if (collectedActions.length > 0) {
        finalReply = "Action preview ready below. Review the details and click Confirm to apply it.";
        break;
      }

      // Skip extra Ollama round-trip for straightforward read queries that already returned a table
      if (
        !needsOpenAnalysis &&
        collectedTables.length > 0 &&
        readToolSummaries.length > 0
      ) {
        finalReply = buildDeterministicReadSummary(readToolSummaries);
        break;
      }
    }

    if (!finalReply && collectedActions.length > 0) {
      finalReply = "Action preview ready below. Review the details and click Confirm to apply it.";
    } else if (!finalReply && collectedTables.length > 0) {
      finalReply = "Here is the data retrieved from PostgreSQL.";
    }

    res.json({
      reply: finalReply,
      durationMs: Date.now() - startedAt,
      tables: collectedTables.slice(0, 1),
      pendingActions: collectedActions.map((a) => ({
        id: a.id,
        type: a.type,
        title: a.title,
        summary: a.summary,
        details: a.details,
        diff: a.diff,
        records: a.records
      }))
    });
  } catch (err: any) {
    console.error("Local AI chat error:", err);
    if (err?.name === "AbortError") {
      return res.status(504).json({ error: "Local AI request timed out. Try a smaller model such as qwen2.5:3b." });
    }
    res.status(err?.statusCode || 500).json({ error: err?.message || "Could not reach local Ollama. Make sure Ollama is running locally." });
  }
});

router.post("/confirm", authenticate, async (req: any, res) => {
  cleanupExpiredActions();
  const { actionId } = req.body || {};
  if (!actionId || typeof actionId !== "string") {
    return res.status(400).json({ error: "actionId is required." });
  }

  const action = pendingActions.get(actionId);
  if (!action) {
    return res.status(404).json({ error: "Pending action not found or expired." });
  }
  if (action.userId !== req.user.id && !req.user.is_superadmin) {
    return res.status(403).json({ error: "You cannot confirm another user's action." });
  }

  try {
    const resultMessage = await executeConfirmedAction(action, req.user, getClientIp(req));
    res.json({ success: true, message: resultMessage });
  } catch (err: any) {
    console.error("Local AI confirm error:", err);
    res.status(err?.statusCode || 500).json({ error: err.message || "Failed to execute confirmed action." });
  }
});

router.post("/cancel", authenticate, async (req: any, res) => {
  const { actionId } = req.body || {};
  const action = actionId ? pendingActions.get(actionId) : undefined;
  if (action && (action.userId === req.user.id || req.user.is_superadmin)) {
    pendingActions.delete(actionId);
  }
  res.json({ success: true });
});

export default router;
