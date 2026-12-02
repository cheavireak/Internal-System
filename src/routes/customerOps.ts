import express from "express";
import { db } from "../db.js";
import { authenticate } from "../middleware/auth.js";
import * as xlsx from "xlsx";
import multer from "multer";
import fs from "fs";
import { logAction } from "../utils/audit.js";
import { getClientIp } from "../utils/ip.js";
import {
  classifyCustomerForYtd,
  computeYtdSummary,
  getDefaultClosedYtdPeriod,
  getPeriodForSnapshotMonth,
  normalizeDateStr,
  saveYtdSnapshot
} from "../utils/ytdSummary.js";

const router = express.Router();
const upload = multer({ dest: "uploads/" });

router.get("/summary", authenticate, async (req: any, res) => {
  const { startDate, endDate } = req.query;
  const customers = await db.prepare("SELECT id, customer_name, pipeline_stage, status, create_date, last_update, is_imported, stage_updated_at, date_have_traffic, COALESCE(api_requests, 0) as api_requests, COALESCE(is_silent, false) as is_silent FROM customers WHERE deleted_at IS NULL").all() as any[];
  console.log("DEBUG: Summary route - customers count:", customers.length);

  const intervals: any[] = [];
  let rangeStart: Date | null = null;
  let rangeEnd: Date | null = null;

  const defaultClosedYtd = getDefaultClosedYtdPeriod();

  if (startDate && endDate) {
    rangeStart = new Date(`${String(startDate).slice(0, 10)}T00:00:00`);
    rangeEnd = new Date(`${String(endDate).slice(0, 10)}T23:59:59.999`);
  } else {
    rangeStart = new Date(`${defaultClosedYtd.periodStart}T00:00:00`);
    rangeEnd = new Date(`${defaultClosedYtd.periodEnd}T23:59:59.999`);
  }

  let currentStart = new Date(rangeStart);
  while (currentStart <= rangeEnd) {
    let currentEnd = new Date(currentStart);
    currentEnd.setHours(23, 59, 59, 999);

    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const label = `${months[currentStart.getMonth()]} ${currentStart.getDate()}`;

    intervals.push({
      start: new Date(currentStart),
      end: new Date(currentEnd),
      label,
      newIntegration: 0,
      toProduction: 0,
      delayProject: 0,
      lostLeads: 0,
      totalNewIntegration: 0,
      totalToProduction: 0,
      totalDelayProject: 0,
      totalLostLeads: 0,
      newIntegrationCustomers: [],
      toProductionCustomers: [],
      delayProjectCustomers: [],
      lostLeadsCustomers: []
    });

    currentStart.setDate(currentStart.getDate() + 1);
  }

  let totalNew = 0, totalProd = 0, totalDelay = 0, totalLost = 0;

  let totalsByStatus = {
    newIntegration: {} as Record<string, number>,
    delayProject: {} as Record<string, number>,
    lostLeads: {} as Record<string, number>,
    toProduction: {} as Record<string, number>
  };

  let periodWeekly = {
    newIntegration: 0,
    delayProject: 0,
    lostLeads: 0,
    toProduction: 0
  };
  let periodDetails = {
    newIntegration: [] as any[],
    delayProject: [] as any[],
    lostLeads: [] as any[],
    toProduction: [] as any[]
  };

  const ytdStartStr = (startDate && typeof startDate === 'string') ? startDate.slice(0, 10) : defaultClosedYtd.periodStart;
  const ytdEndStr = (endDate && typeof endDate === 'string') ? endDate.slice(0, 10) : defaultClosedYtd.periodEnd;

  let pipelineTotalCustomers = 0;
  let pipelineTotalApiRequests = 0;
  const goLiveCustomers: any[] = [];
  const pendingGoLiveCustomers: any[] = [];
  const waitingActiveCustomers: any[] = [];
  const goSilentDelayedCustomers: any[] = [];
  const cancelLostCustomers: any[] = [];

  customers.forEach(c => {
    if (!c.create_date) return;
    const createTime = new Date(c.create_date).getTime();
    const updateTime = new Date(c.last_update || c.create_date).getTime();
    
    const isImported = c.is_imported === true || c.is_imported === 1;
    const stageUpdateTime = c.stage_updated_at ? new Date(c.stage_updated_at).getTime() : updateTime;
    const newIntegrationTime = c.stage_updated_at ? new Date(c.stage_updated_at).getTime() : createTime;
    
    // Is it a real move?
    const isRealMove = c.stage_updated_at ? true : (!isImported && (updateTime - createTime) > 10000);

    const cStatus = c.pipeline_stage === 'SandboxToProduction' ? 'Live' : (c.status || 'Not Set');
    const apiReqs = Math.max(0, Number(c.api_requests) || 0);

    const rStart = rangeStart.getTime();
    const rEnd = rangeEnd.getTime();
    
    if (c.pipeline_stage === 'NewIntegration' && newIntegrationTime <= rEnd) {
      totalNew++;
      totalsByStatus.newIntegration[cStatus] = (totalsByStatus.newIntegration[cStatus] || 0) + 1;
    }
    if (c.pipeline_stage === 'SandboxToProduction' && stageUpdateTime <= rEnd) {
      totalProd++;
      totalsByStatus.toProduction[cStatus] = (totalsByStatus.toProduction[cStatus] || 0) + 1;
    }
    if (c.pipeline_stage === 'Delay' && stageUpdateTime <= rEnd) {
      totalDelay++;
      totalsByStatus.delayProject[cStatus] = (totalsByStatus.delayProject[cStatus] || 0) + 1;
    }
    if (c.pipeline_stage === 'Lost' && stageUpdateTime <= rEnd) {
      totalLost++;
      totalsByStatus.lostLeads[cStatus] = (totalsByStatus.lostLeads[cStatus] || 0) + 1;
    }

    // Pipeline Summary: strictly mutually exclusive YTD buckets (excludes SMPP), matching Year-To-Date Totals
    const createDateStr = normalizeDateStr(c.create_date);
    const isNonSmpp = !c.pipeline_stage || c.pipeline_stage !== 'SMPP';
    if (isNonSmpp && createDateStr && createDateStr >= ytdStartStr && createDateStr <= ytdEndStr) {
      pipelineTotalCustomers++;
      pipelineTotalApiRequests += apiReqs;
      const item = {
        id: c.id,
        name: c.customer_name || 'Unnamed Customer',
        stage: c.pipeline_stage || 'NewIntegration',
        status: cStatus,
        date: createDateStr
      };

      const classification = classifyCustomerForYtd(c);
      if (classification.category === 'complete' && classification.subCategory === 'live') {
        goLiveCustomers.push(item);
      } else if (classification.category === 'complete' && classification.subCategory === 'pending') {
        pendingGoLiveCustomers.push(item);
      } else if (classification.category === 'waitingStart' || classification.category === 'activeWorking') {
        waitingActiveCustomers.push(item);
      } else if (classification.category === 'goSilent') {
        goSilentDelayedCustomers.push(item);
      } else {
        cancelLostCustomers.push(item);
      }
    }

    // Calculate exact period movements
    if (c.pipeline_stage === 'NewIntegration') {
      const isNewIntMove = c.stage_updated_at ? true : !isImported;
      if (isNewIntMove && newIntegrationTime >= rStart && newIntegrationTime <= rEnd) {
        periodWeekly.newIntegration++;
        periodDetails.newIntegration.push({ id: c.id, name: c.customer_name, date: new Date(newIntegrationTime).toISOString() });
      }
    }
    if (c.pipeline_stage === 'SandboxToProduction' && isRealMove) {
      if (stageUpdateTime >= rStart && stageUpdateTime <= rEnd) {
        periodWeekly.toProduction++;
        periodDetails.toProduction.push({ id: c.id, name: c.customer_name, date: new Date(stageUpdateTime).toISOString() });
      }
    }
    if (c.pipeline_stage === 'Delay' && isRealMove) {
      if (stageUpdateTime >= rStart && stageUpdateTime <= rEnd) {
        periodWeekly.delayProject++;
        periodDetails.delayProject.push({ id: c.id, name: c.customer_name, date: new Date(stageUpdateTime).toISOString() });
      }
    }
    if (c.pipeline_stage === 'Lost' && isRealMove) {
      if (stageUpdateTime >= rStart && stageUpdateTime <= rEnd) {
        periodWeekly.lostLeads++;
        periodDetails.lostLeads.push({ id: c.id, name: c.customer_name, date: new Date(stageUpdateTime).toISOString() });
      }
    }

    intervals.forEach(w => {
      const wStart = w.start.getTime();
      const wEnd = w.end.getTime();

      // Interval movements
      if (c.pipeline_stage === 'NewIntegration') {
        const isNewIntMove = c.stage_updated_at ? true : !isImported;
        if (isNewIntMove && newIntegrationTime >= wStart && newIntegrationTime <= wEnd) {
          w.newIntegration++;
          w.newIntegrationCustomers.push({ id: c.id, name: c.customer_name, date: new Date(newIntegrationTime).toISOString() });
        }
      }
      if (c.pipeline_stage === 'SandboxToProduction' && isRealMove) {
        if (stageUpdateTime >= wStart && stageUpdateTime <= wEnd) {
          w.toProduction++;
          w.toProductionCustomers.push({ id: c.id, name: c.customer_name, date: new Date(stageUpdateTime).toISOString() });
        }
      }
      if (c.pipeline_stage === 'Delay' && isRealMove) {
        if (stageUpdateTime >= wStart && stageUpdateTime <= wEnd) {
          w.delayProject++;
          w.delayProjectCustomers.push({ id: c.id, name: c.customer_name, date: new Date(stageUpdateTime).toISOString() });
        }
      }
      if (c.pipeline_stage === 'Lost' && isRealMove) {
        if (stageUpdateTime >= wStart && stageUpdateTime <= wEnd) {
          w.lostLeads++;
          w.lostLeadsCustomers.push({ id: c.id, name: c.customer_name, date: new Date(stageUpdateTime).toISOString() });
        }
      }

      // Cumulative totals (including imports) up to this interval
      if (c.pipeline_stage === 'NewIntegration' && newIntegrationTime <= wEnd) w.totalNewIntegration++;
      if (c.pipeline_stage === 'SandboxToProduction' && stageUpdateTime <= wEnd) w.totalToProduction++;
      if (c.pipeline_stage === 'Delay' && stageUpdateTime <= wEnd) w.totalDelayProject++;
      if (c.pipeline_stage === 'Lost' && stageUpdateTime <= wEnd) w.totalLostLeads++;
    });
  });

  const allocatePercentages = (counts: number[], total: number): number[] => {
    if (total <= 0) return counts.map(() => 0);
    const exactTenths = counts.map(c => (c / total) * 1000);
    const floored = exactTenths.map(v => Math.floor(v));
    const remainder = 1000 - floored.reduce((a, b) => a + b, 0);
    const indices = counts
      .map((_, idx) => ({ idx, frac: exactTenths[idx] - floored[idx] }))
      .sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < remainder; i++) {
      floored[indices[i % indices.length].idx] += 1;
    }
    return floored.map(v => v / 10);
  };

  const [pctLive, pctPending, pctWaitingActive, pctSilentDelayed, pctCanceledLost] = allocatePercentages(
    [
      goLiveCustomers.length,
      pendingGoLiveCustomers.length,
      waitingActiveCustomers.length,
      goSilentDelayedCustomers.length,
      cancelLostCustomers.length
    ],
    pipelineTotalCustomers
  );

  res.json({
    totals: {
      newIntegration: totalNew,
      delayProject: totalDelay,
      lostLeads: totalLost,
      toProduction: totalProd
    },
    totalsByStatus,
    weekly: periodWeekly,
    weeklyDetails: periodDetails,
    pipelineSummary: {
      periodStart: ytdStartStr,
      periodEnd: ytdEndStr,
      totalCustomers: pipelineTotalCustomers,
      totalApiRequests: pipelineTotalApiRequests,
      liveProduction: {
        count: goLiveCustomers.length,
        percentage: pctLive,
        customers: goLiveCustomers
      },
      completedStatus: {
        count: pendingGoLiveCustomers.length,
        percentage: pctPending,
        customers: pendingGoLiveCustomers
      },
      inProgress: {
        count: waitingActiveCustomers.length,
        percentage: pctWaitingActive,
        customers: waitingActiveCustomers
      },
      pendingDelay: {
        count: goSilentDelayedCustomers.length,
        percentage: pctSilentDelayed,
        customers: goSilentDelayedCustomers
      },
      cancelLost: {
        count: cancelLostCustomers.length,
        percentage: pctCanceledLost,
        customers: cancelLostCustomers
      }
    },
    graphData: intervals.map(w => ({
      date: w.label,
      newIntegration: w.newIntegration,
      toProduction: w.toProduction,
      delayProject: w.delayProject,
      lostLeads: w.lostLeads,
      totalNewIntegration: w.totalNewIntegration,
      totalToProduction: w.totalToProduction,
      totalDelayProject: w.totalDelayProject,
      totalLostLeads: w.totalLostLeads
    }))
  });
});

router.get("/stage-detail/:stage", authenticate, async (req: any, res) => {
  try {
    const { stage } = req.params;
    const { endDate } = req.query;
    const allowedStages = ['NewIntegration', 'SandboxToProduction', 'Delay', 'Lost'];
    if (!allowedStages.includes(stage)) {
      return res.status(400).json({ error: "Invalid pipeline stage" });
    }

    let rEnd: number;
    if (endDate && typeof endDate === 'string') {
      const d = new Date(endDate);
      d.setHours(23, 59, 59, 999);
      rEnd = d.getTime();
    } else {
      const d = new Date();
      d.setHours(23, 59, 59, 999);
      rEnd = d.getTime();
    }

    const rows = (await db.prepare(`
      SELECT id, customer_name, pipeline_stage, status, create_date, last_update,
             stage_updated_at, date_to_production, date_have_traffic, pro_account, sale_owner,
             COALESCE(api_requests, 0) as api_requests,
             COALESCE(is_silent, false) as is_silent
      FROM customers
      WHERE deleted_at IS NULL AND pipeline_stage = ?
      ORDER BY create_date DESC, id DESC
    `).all(stage)) as any[];

    const customers: any[] = [];
    let totalApiRequests = 0;
    const statusCounts: Record<string, number> = {};
    let waitingStart = 0;
    let activeWorking = 0;
    let completed = 0;
    let goSilent = 0;
    let live = 0;
    let pending = 0;

    for (const c of rows) {
      if (!c.create_date) continue;
      const createTime = new Date(c.create_date).getTime();
      const updateTime = new Date(c.last_update || c.create_date).getTime();
      const stageUpdateTime = c.stage_updated_at ? new Date(c.stage_updated_at).getTime() : updateTime;
      const newIntegrationTime = c.stage_updated_at ? new Date(c.stage_updated_at).getTime() : createTime;

      const checkTime = stage === 'NewIntegration' ? newIntegrationTime : stageUpdateTime;
      if (checkTime > rEnd) continue;

      const apiReqs = Math.max(0, Number(c.api_requests) || 0);
      const isSilent = c.is_silent === true || c.is_silent === 1 || c.is_silent === 'true';
      const statusLabel = stage === 'SandboxToProduction' ? 'Live' : (c.status || 'Not Set');
      const statusLower = String(statusLabel || '').trim().toLowerCase();

      totalApiRequests += apiReqs;
      statusCounts[statusLabel] = (statusCounts[statusLabel] || 0) + 1;

      let category = '';
      if (stage === 'NewIntegration') {
        if (isSilent) {
          goSilent++;
          category = 'goSilent';
        } else if (statusLower === 'completed') {
          completed++;
          category = 'completed';
        } else if (statusLower === 'not yet' || statusLower === '') {
          waitingStart++;
          category = 'waitingStart';
        } else {
          activeWorking++;
          category = 'activeWorking';
        }
      } else if (stage === 'SandboxToProduction') {
        if (isSilent) {
          goSilent++;
          category = 'goSilent';
        } else {
          live++;
          category = 'live';
        }
      } else if (stage === 'Delay') {
        goSilent++;
        category = 'goSilent';
      } else {
        category = 'canceled';
      }

      customers.push({
        id: c.id,
        customer_name: c.customer_name || 'Unnamed Customer',
        pipeline_stage: c.pipeline_stage,
        status: statusLabel,
        create_date: normalizeDateStr(c.create_date),
        date_to_production: normalizeDateStr(c.date_to_production),
        date_have_traffic: normalizeDateStr(c.date_have_traffic),
        sale_owner: c.sale_owner || '',
        api_requests: apiReqs,
        is_silent: isSilent,
        category
      });
    }

    res.json({
      stage,
      totalCustomers: customers.length,
      totalApiRequests,
      statusCounts,
      breakdown: {
        waitingStart,
        activeWorking,
        completed,
        goSilent,
        live,
        pending
      },
      customers
    });
  } catch (e: any) {
    console.error("Error fetching stage detail:", e);
    res.status(500).json({ error: e.message });
  }
});

router.get("/ytd-summary", authenticate, async (req: any, res) => {
  try {
    const { mode = "closed_month", snapshotMonth, startDate, endDate, live } = req.query;

    const availableSnapshots = (await db
      .prepare(
        "SELECT snapshot_month, period_start, period_end, created_at, created_by FROM ytd_snapshots ORDER BY snapshot_month DESC"
      )
      .all()) as any[];

    let periodStart: string;
    let periodEnd: string;
    let targetSnapshotMonth: string;

    if (mode === "ytd_today") {
      const now = new Date();
      periodStart = `${now.getFullYear()}-01-01`;
      periodEnd = normalizeDateStr(now) || `${now.getFullYear()}-12-31`;
      targetSnapshotMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    } else if (startDate && endDate) {
      periodStart = String(startDate);
      periodEnd = String(endDate);
      targetSnapshotMonth = periodEnd.slice(0, 7);
    } else if (snapshotMonth && typeof snapshotMonth === "string") {
      const parsed = getPeriodForSnapshotMonth(snapshotMonth);
      if (parsed) {
        periodStart = parsed.periodStart;
        periodEnd = parsed.periodEnd;
        targetSnapshotMonth = parsed.snapshotMonth;
      } else {
        const def = getDefaultClosedYtdPeriod();
        periodStart = def.periodStart;
        periodEnd = def.periodEnd;
        targetSnapshotMonth = def.snapshotMonth;
      }
    } else {
      const def = getDefaultClosedYtdPeriod();
      periodStart = def.periodStart;
      periodEnd = def.periodEnd;
      targetSnapshotMonth = def.snapshotMonth;
    }

    // Check if we should return a saved monthly snapshot
    const shouldCheckSnapshot = mode !== "ytd_today" && !(startDate && endDate) && live !== "true";
    if (shouldCheckSnapshot) {
      const existing = (await db
        .prepare("SELECT * FROM ytd_snapshots WHERE snapshot_month = ?")
        .get(targetSnapshotMonth)) as any;

      if (existing) {
        const parsedJson = JSON.parse(existing.summary_json);
        return res.json({
          periodStart: normalizeDateStr(existing.period_start) || periodStart,
          periodEnd: normalizeDateStr(existing.period_end) || periodEnd,
          snapshotMonth: existing.snapshot_month,
          isSnapshot: true,
          snapshotMeta: {
            created_at: existing.created_at,
            created_by: existing.created_by
          },
          availableSnapshots: availableSnapshots.map((s) => ({
            snapshot_month: s.snapshot_month,
            period_start: normalizeDateStr(s.period_start),
            period_end: normalizeDateStr(s.period_end),
            created_at: s.created_at,
            created_by: s.created_by
          })),
          totals: parsedJson.totals,
          details: parsedJson.details
        });
      }
    }

    const computed = await computeYtdSummary(periodStart, periodEnd, targetSnapshotMonth);
    res.json({
      ...computed,
      isSnapshot: false,
      snapshotMeta: null,
      availableSnapshots: availableSnapshots.map((s) => ({
        snapshot_month: s.snapshot_month,
        period_start: normalizeDateStr(s.period_start),
        period_end: normalizeDateStr(s.period_end),
        created_at: s.created_at,
        created_by: s.created_by
      }))
    });
  } catch (e: any) {
    console.error("Error computing YTD summary:", e);
    res.status(500).json({ error: e.message });
  }
});

router.post("/ytd-summary/snapshot", authenticate, async (req: any, res) => {
  try {
    const { snapshotMonth, startDate, endDate } = req.body || {};
    let periodStart: string;
    let periodEnd: string;
    let targetMonth: string;

    if (snapshotMonth && typeof snapshotMonth === "string") {
      const parsed = getPeriodForSnapshotMonth(snapshotMonth);
      if (!parsed) {
        return res.status(400).json({ error: "Invalid snapshotMonth format (expected YYYY-MM)" });
      }
      periodStart = startDate || parsed.periodStart;
      periodEnd = endDate || parsed.periodEnd;
      targetMonth = parsed.snapshotMonth;
    } else {
      const def = getDefaultClosedYtdPeriod();
      periodStart = startDate || def.periodStart;
      periodEnd = endDate || def.periodEnd;
      targetMonth = def.snapshotMonth;
    }

    const saved = await saveYtdSnapshot(
      targetMonth,
      periodStart,
      periodEnd,
      req.user?.name || "User",
      true
    );

    logAction(
      "create",
      "system",
      targetMonth,
      `Saved YTD monthly snapshot for ${targetMonth} (${periodStart} to ${periodEnd})`,
      req.user?.id,
      req.user?.name,
      getClientIp(req)
    );

    res.json({ success: true, ...saved, isSnapshot: true });
  } catch (e: any) {
    console.error("Error saving YTD snapshot:", e);
    res.status(500).json({ error: e.message });
  }
});

router.delete("/ytd-summary/snapshot/:month", authenticate, async (req: any, res) => {
  try {
    const month = req.params.month;
    await db.prepare("DELETE FROM ytd_snapshots WHERE snapshot_month = ?").run(month);
    logAction(
      "delete",
      "system",
      month,
      `Unlocked/deleted YTD monthly snapshot for ${month}`,
      req.user?.id,
      req.user?.name,
      getClientIp(req)
    );
    res.json({ success: true });
  } catch (e: any) {
    console.error("Error deleting YTD snapshot:", e);
    res.status(500).json({ error: e.message });
  }
});

router.get("/export", authenticate, async (req: any, res) => {
  const customers = await db.prepare("SELECT * FROM customers WHERE deleted_at IS NULL ORDER BY create_date DESC").all() as any[];
  
  const formattedCustomers = customers.map(c => {
    const formatted: any = { ...c };
    for (const key in formatted) {
      if (formatted[key] && typeof formatted[key] === 'string' && formatted[key].match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)) {
        try {
          const d = new Date(formatted[key]);
          if (!isNaN(d.getTime())) {
            formatted[key] = d.toISOString().split('T')[0];
          }
        } catch (e) {}
      }
    }
    return formatted;
  });

  const ws = xlsx.utils.json_to_sheet(formattedCustomers);
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, "Customers");
  
  const buffer = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
  
  res.setHeader('Content-Disposition', 'attachment; filename="export.xlsx"');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buffer);
});

router.post("/import-json", authenticate, async (req: any, res) => {
  const { data, pipelineStage } = req.body;
  if (!data || !Array.isArray(data)) {
    return res.status(400).json({ error: "Invalid data format" });
  }

  try {
    const stmt = db.prepare(`
      INSERT INTO customers (
        create_date, customer_name, type, content, feedback_from_customer,
        last_update, status, completed_date, pro_account, sale_owner,
        sale_updated, other, pipeline_stage, priority, next_follow_up_date, tags,
        status_in_production, date_to_production, date_have_traffic, is_imported, stage_updated_at, custom_data
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE, NULL, ?)
    `);
    
    const standardKeys = ['create_date', 'customer_name', 'type', 'content', 'feedback_from_customer', 'last_update', 'status', 'completed_date', 'pro_account', 'sale_owner', 'sale_updated', 'other', 'pipeline_stage', 'priority', 'next_follow_up_date', 'tags', 'status_in_production', 'date_to_production', 'date_have_traffic'];

    const insertMany = db.transaction(async (rows: any[]) => {
      for (const row of rows) {
        const customData: any = {};
        Object.keys(row).forEach(key => {
          if (!standardKeys.includes(key) && key !== 'id') {
            customData[key] = row[key];
          }
        });

        await stmt.run(
          row.create_date || new Date().toISOString().split('T')[0],
          row.customer_name || 'Unknown',
          row.type || '',
          row.content || '',
          row.feedback_from_customer || '',
          row.last_update || new Date().toISOString().split('T')[0],
          (pipelineStage || 'NewIntegration') === 'SandboxToProduction' ? 'Live' : (row.status || 'Testing'),
          row.completed_date || null,
          row.pro_account || 'No',
          row.sale_owner || req.user.name,
          row.sale_updated || '',
          row.other || '',
          pipelineStage || 'NewIntegration',
          row.priority || 'Med',
          row.next_follow_up_date || null,
          row.tags || '',
          row.status_in_production || '',
          row.date_to_production || null,
          row.date_have_traffic || null,
          JSON.stringify(customData)
        );
      }
    });
    
    await insertMany(data);
    logAction('import', 'customer', null, `Imported ${data.length} customers via Excel`, req.user.id, req.user.name, getClientIp(req));
    res.json({ success: true, count: data.length });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/import", authenticate, upload.single("file"), async (req: any, res) => {
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });
  
  const sheetName = req.body.sheetName;
  const pipelineStage = req.body.pipelineStage || 'NewIntegration';
  
  try {
    const fileData = fs.readFileSync(req.file.path);
    const wb = xlsx.read(fileData, { type: 'buffer' });
    const ws = sheetName ? wb.Sheets[sheetName] : wb.Sheets[wb.SheetNames[0]];
    if (!ws) throw new Error("Sheet not found");
    const data = xlsx.utils.sheet_to_json(ws);
    
    const stmt = db.prepare(`
      INSERT INTO customers (
        create_date, customer_name, type, content, feedback_from_customer,
        last_update, status, completed_date, pro_account, sale_owner,
        sale_updated, other, pipeline_stage, priority, next_follow_up_date, tags,
        is_imported, stage_updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE, NULL)
    `);
    
    const insertMany = db.transaction(async (rows: any[]) => {
      for (const row of rows) {
        await stmt.run(
          row['Create Date'] || row.create_date || new Date().toISOString().split('T')[0],
          row['Customer'] || row.customer_name || 'Unknown',
          row['Type'] || row.type || '',
          row['Content'] || row.content || '',
          row['Feedback from customer'] || row.feedback_from_customer || '',
          row['Last Update'] || row.last_update || new Date().toISOString().split('T')[0],
          pipelineStage === 'SandboxToProduction' ? 'Live' : (row['Status'] || row.status || 'Testing'),
          row['Completed date'] || row.completed_date || null,
          row['Pro. Account'] || row.pro_account || 'No',
          row['Sale'] || row.sale_owner || req.user.name,
          row['Sale updated'] || row.sale_updated || '',
          row['Other'] || row.other || '',
          pipelineStage,
          row['Priority'] || row.priority || 'Med',
          row['Next Follow Up'] || row.next_follow_up_date || null,
          row['Tags'] || row.tags || ''
        );
      }
    });
    
    await insertMany(data);
    fs.unlinkSync(req.file.path);
    
    logAction('import', 'customer', null, `Imported ${data.length} customers via Excel`, req.user.id, req.user.name, getClientIp(req));
    res.json({ success: true, count: data.length });
  } catch (e: any) {
    if (req.file) fs.unlinkSync(req.file.path);
    res.status(500).json({ error: e.message });
  }
});

export default router;
