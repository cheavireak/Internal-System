import { db, pool } from "../db.js";

export interface YtdCustomerItem {
  id: number;
  name: string;
  pipeline_stage: string;
  status: string;
  create_date: string;
  date_to_production: string | null;
  date_have_traffic: string | null;
  pro_account: string | null;
  sale_owner: string | null;
  category: "waitingStart" | "activeWorking" | "goSilent" | "complete";
  subCategory?: "live" | "pending" | "canceled";
}

export interface YtdTotals {
  totalRequest: number;
  waitingStart: number;
  activeWorking: number;
  goSilent: number;
  complete: number;
  live: number;
  pending: number;
  canceled: number;
}

export interface YtdDetails {
  totalRequest: YtdCustomerItem[];
  waitingStart: YtdCustomerItem[];
  activeWorking: YtdCustomerItem[];
  goSilent: YtdCustomerItem[];
  complete: YtdCustomerItem[];
  live: YtdCustomerItem[];
  pending: YtdCustomerItem[];
  canceled: YtdCustomerItem[];
}

export interface YtdComputedResult {
  periodStart: string;
  periodEnd: string;
  snapshotMonth: string;
  totals: YtdTotals;
  details: YtdDetails;
}

export function normalizeDateStr(val: any): string | null {
  if (!val) return null;
  if (val instanceof Date) {
    if (isNaN(val.getTime())) return null;
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, "0");
    const d = String(val.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const str = String(val).trim();
  if (!str) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, "0");
    const d = String(parsed.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return null;
}

/**
 * Returns the default closed-month YTD period based on the reference date.
 * Starting Dec 2026 -> Jan 1, 2026 to Nov 30, 2026 (snapshotMonth: "2026-11").
 * Starting Jan 2027 -> Jan 1, 2026 to Dec 31, 2026 (snapshotMonth: "2026-12").
 */
export function getDefaultClosedYtdPeriod(referenceDate: Date = new Date()) {
  const year = referenceDate.getFullYear();
  const monthIdx = referenceDate.getMonth(); // 0 = Jan, 11 = Dec

  let targetYear = year;
  let endMonthIdx = monthIdx - 1;
  if (endMonthIdx < 0) {
    targetYear = year - 1;
    endMonthIdx = 11;
  }

  const lastDayOfEndMonth = new Date(targetYear, endMonthIdx + 1, 0).getDate();
  const endMonthStr = String(endMonthIdx + 1).padStart(2, "0");
  const endDayStr = String(lastDayOfEndMonth).padStart(2, "0");

  return {
    periodStart: `${targetYear}-01-01`,
    periodEnd: `${targetYear}-${endMonthStr}-${endDayStr}`,
    snapshotMonth: `${targetYear}-${endMonthStr}`,
  };
}

export function getPeriodForSnapshotMonth(snapshotMonth: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(snapshotMonth.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const monthNum = Number(match[2]);
  if (monthNum < 1 || monthNum > 12) return null;
  const lastDay = new Date(year, monthNum, 0).getDate();
  return {
    periodStart: `${year}-01-01`,
    periodEnd: `${year}-${String(monthNum).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
    snapshotMonth: `${year}-${String(monthNum).padStart(2, "0")}`,
  };
}

/**
 * Classifies a non-SMPP customer record into Albert's mutually exclusive YTD categories:
 * Level 1: waitingStart | activeWorking | goSilent | complete
 * Level 2 (under complete): live | pending | canceled
 */
export function classifyCustomerForYtd(c: any): {
  category: "waitingStart" | "activeWorking" | "goSilent" | "complete";
  subCategory?: "live" | "pending" | "canceled";
} {
  const stage = String(c.pipeline_stage || "").trim();
  const status = String(c.status || "").trim().toLowerCase();
  const hasTraffic = Boolean(c.date_have_traffic && String(c.date_have_traffic).trim() !== "");

  // 1. Canceled (Lost stage or explicit Lost/Canceled status)
  if (
    stage === "Lost" ||
    status === "lost" ||
    status === "canceled" ||
    status === "cancelled"
  ) {
    return { category: "complete", subCategory: "canceled" };
  }

  // 2. Live (Completed testing + commercial + traffic on production, or status Production/Live)
  if (
    status === "production" ||
    status === "live" ||
    (stage === "SandboxToProduction" && hasTraffic)
  ) {
    return { category: "complete", subCategory: "live" };
  }

  // 3. Pending (In SandboxToProduction without traffic/Production status yet, or Completed/Pending status waiting go-live)
  if (
    stage === "SandboxToProduction" ||
    status === "completed" ||
    status === "pending"
  ) {
    return { category: "complete", subCategory: "pending" };
  }

  // 4. Go Silent (Delay = paused after follow-ups with no reply & confirmed delay; Expired; or explicit Go Silent status)
  if (
    stage === "Delay" ||
    stage === "Expired" ||
    status === "delay" ||
    status === "go silent" ||
    status === "silent" ||
    status === "expired"
  ) {
    return { category: "goSilent" };
  }

  // 5. Waiting Start (Not yet / Waiting Start / blank)
  if (
    status === "not yet" ||
    status === "waiting start" ||
    status === "waiting" ||
    status === ""
  ) {
    return { category: "waitingStart" };
  }

  // 6. Active Working (Testing / Active Working / In Progress / other active states)
  return { category: "activeWorking" };
}

export async function computeYtdSummary(
  periodStart: string,
  periodEnd: string,
  snapshotMonth?: string
): Promise<YtdComputedResult> {
  const customers = (await db
    .prepare(
      `SELECT id, customer_name, pipeline_stage, status, create_date,
              date_to_production, date_have_traffic, pro_account, sale_owner
       FROM customers
       WHERE deleted_at IS NULL AND (pipeline_stage IS NULL OR pipeline_stage != 'SMPP')
       ORDER BY create_date DESC, id DESC`
    )
    .all()) as any[];

  const totals: YtdTotals = {
    totalRequest: 0,
    waitingStart: 0,
    activeWorking: 0,
    goSilent: 0,
    complete: 0,
    live: 0,
    pending: 0,
    canceled: 0,
  };

  const details: YtdDetails = {
    totalRequest: [],
    waitingStart: [],
    activeWorking: [],
    goSilent: [],
    complete: [],
    live: [],
    pending: [],
    canceled: [],
  };

  for (const c of customers) {
    const createDateStr = normalizeDateStr(c.create_date);
    if (!createDateStr) continue;
    if (createDateStr < periodStart || createDateStr > periodEnd) continue;

    const classification = classifyCustomerForYtd(c);
    const item: YtdCustomerItem = {
      id: c.id,
      name: c.customer_name || "Unnamed Customer",
      pipeline_stage: c.pipeline_stage || "NewIntegration",
      status: c.status || "Not Set",
      create_date: createDateStr,
      date_to_production: normalizeDateStr(c.date_to_production),
      date_have_traffic: normalizeDateStr(c.date_have_traffic),
      pro_account: c.pro_account || null,
      sale_owner: c.sale_owner || null,
      category: classification.category,
      subCategory: classification.subCategory,
    };

    totals.totalRequest++;
    details.totalRequest.push(item);

    if (classification.category === "waitingStart") {
      totals.waitingStart++;
      details.waitingStart.push(item);
    } else if (classification.category === "activeWorking") {
      totals.activeWorking++;
      details.activeWorking.push(item);
    } else if (classification.category === "goSilent") {
      totals.goSilent++;
      details.goSilent.push(item);
    } else if (classification.category === "complete") {
      totals.complete++;
      details.complete.push(item);
      if (classification.subCategory === "live") {
        totals.live++;
        details.live.push(item);
      } else if (classification.subCategory === "pending") {
        totals.pending++;
        details.pending.push(item);
      } else if (classification.subCategory === "canceled") {
        totals.canceled++;
        details.canceled.push(item);
      }
    }
  }

  return {
    periodStart,
    periodEnd,
    snapshotMonth: snapshotMonth || periodEnd.slice(0, 7),
    totals,
    details,
  };
}

export async function saveYtdSnapshot(
  snapshotMonth: string,
  periodStart: string,
  periodEnd: string,
  createdBy: string = "System",
  overwrite: boolean = false
) {
  const computed = await computeYtdSummary(periodStart, periodEnd, snapshotMonth);
  const jsonPayload = JSON.stringify({
    totals: computed.totals,
    details: computed.details,
  });

  if (overwrite) {
    await pool.query(
      `INSERT INTO ytd_snapshots (snapshot_month, period_start, period_end, summary_json, created_at, created_by)
       VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, $5)
       ON CONFLICT (snapshot_month) DO UPDATE
       SET period_start = EXCLUDED.period_start,
           period_end = EXCLUDED.period_end,
           summary_json = EXCLUDED.summary_json,
           created_at = CURRENT_TIMESTAMP,
           created_by = EXCLUDED.created_by`,
      [snapshotMonth, periodStart, periodEnd, jsonPayload, createdBy]
    );
  } else {
    await pool.query(
      `INSERT INTO ytd_snapshots (snapshot_month, period_start, period_end, summary_json, created_at, created_by)
       VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, $5)
       ON CONFLICT (snapshot_month) DO NOTHING`,
      [snapshotMonth, periodStart, periodEnd, jsonPayload, createdBy]
    );
  }

  return computed;
}
