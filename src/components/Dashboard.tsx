import { useState, useEffect, useCallback } from "react";
import { BarChart3, TrendingUp, AlertTriangle, CheckCircle2, Calendar, Download, Lock, Unlock, RefreshCw, ChevronRight } from "lucide-react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { format } from 'date-fns';
import { generateWeeklyReport } from "../services/reportService";
import { useToast } from "../contexts/ToastContext";

const CustomTooltip = ({ active, payload, label }: any) => {
  if (active && payload && payload.length) {
    return (
      <div className="bg-white dark:bg-gray-800 p-4 border border-gray-200 dark:border-gray-700 rounded-lg shadow-md min-w-[250px] max-w-sm">
        <p className="font-semibold text-gray-900 dark:text-white mb-3">{label}</p>
        {payload.map((entry: any, index: number) => {
          const totalKey = `total${entry.dataKey.charAt(0).toUpperCase() + entry.dataKey.slice(1)}`;
          const customersKey = `${entry.dataKey}Customers`;
          const totalVal = entry.payload[totalKey];
          const customers = entry.payload[customersKey] || [];
          
          return (
            <div key={index} className="mb-3 last:mb-0">
              <div className="flex items-center justify-between gap-4 text-sm mb-1">
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: entry.color }}></span>
                  <span className="font-medium text-gray-700 dark:text-gray-300">{entry.name}:</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-bold" style={{ color: entry.color }}>{entry.value}</span>
                  <span className="text-gray-400 text-xs w-16 text-right">(Total: {totalVal})</span>
                </div>
              </div>
              {customers.length > 0 && (
                <div className="pl-5 text-xs text-gray-500 dark:text-gray-400 max-h-24 overflow-y-auto mt-1 space-y-1">
                  {customers.map((c: any, i: number) => (
                    <div key={i} className="flex justify-between items-center bg-gray-50 dark:bg-gray-700/50 p-1 rounded">
                      <span className="truncate pr-2">{c.name}</span>
                      <span className="shrink-0 font-medium">{format(new Date(c.date), 'HH:mm')}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }
  return null;
};

export default function Dashboard() {
  const [summary, setSummary] = useState<any>({
    totals: {
      newIntegration: 0,
      delayProject: 0,
      lostLeads: 0,
      toProduction: 0
    },
    totalsByStatus: {
      newIntegration: {},
      delayProject: {},
      lostLeads: {},
      toProduction: {}
    },
    weekly: {
      newIntegration: 0,
      delayProject: 0,
      lostLeads: 0,
      toProduction: 0
    },
    weeklyDetails: {
      newIntegration: [],
      delayProject: [],
      lostLeads: [],
      toProduction: []
    },
    graphData: []
  });

  const getStartOfMonth = () => {
    const d = new Date();
    d.setDate(1);
    return d.toISOString().split('T')[0];
  };

  const getToday = () => {
    return new Date().toISOString().split('T')[0];
  };

  const [startDate, setStartDate] = useState(getStartOfMonth());
  const [endDate, setEndDate] = useState(getToday());
  const [isExporting, setIsExporting] = useState(false);
  const [modalData, setModalData] = useState<{ title: string; customers?: any[]; totalsByStatus?: Record<string, number>; isYtd?: boolean } | null>(null);
  const { showToast } = useToast();

  // YTD Executive Summary state
  const [ytdMode, setYtdMode] = useState<'closed_month' | 'ytd_today' | 'snapshot'>('closed_month');
  const [ytdSnapshotMonth, setYtdSnapshotMonth] = useState<string>("");
  const [ytdData, setYtdData] = useState<any>(null);
  const [isYtdLoading, setIsYtdLoading] = useState(true);
  const [isSavingSnapshot, setIsSavingSnapshot] = useState(false);

  const isDefaultRange = startDate === getStartOfMonth() && endDate === getToday();
  const currentMonthName = new Date().toLocaleString('default', { month: 'long' });
  const displayLabel = isDefaultRange ? `this month (${currentMonthName})` : (startDate && endDate ? `${format(new Date(startDate), 'MMM d')} - ${format(new Date(endDate), 'MMM d')}` : `this month (${currentMonthName})`);
  const modalLabel = isDefaultRange ? "This Month" : (startDate && endDate ? "in Selected Range" : "This Month");

  const fetchYtdSummary = useCallback(() => {
    setIsYtdLoading(true);
    const qs = new URLSearchParams();
    if (ytdMode === 'ytd_today') {
      qs.set('mode', 'ytd_today');
    } else if (ytdMode === 'snapshot' && ytdSnapshotMonth) {
      qs.set('mode', 'closed_month');
      qs.set('snapshotMonth', ytdSnapshotMonth);
    } else {
      qs.set('mode', 'closed_month');
    }

    fetch(`/api/ytd-summary?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${localStorage.getItem("token")}` }
    })
      .then(res => res.json())
      .then(data => {
        if (data && data.totals) {
          setYtdData(data);
        }
      })
      .catch(err => console.error("Failed to fetch YTD summary:", err))
      .finally(() => setIsYtdLoading(false));
  }, [ytdMode, ytdSnapshotMonth]);

  useEffect(() => {
    fetchYtdSummary();
  }, [fetchYtdSummary]);

  const handleSaveSnapshot = async () => {
    if (!ytdData) return;
    setIsSavingSnapshot(true);
    try {
      const res = await fetch("/api/ytd-summary/snapshot", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${localStorage.getItem("token")}`
        },
        body: JSON.stringify({
          snapshotMonth: ytdData.snapshotMonth,
          startDate: ytdData.periodStart,
          endDate: ytdData.periodEnd
        })
      });
      if (res.ok) {
        showToast(`YTD snapshot locked for ${ytdData.snapshotMonth}`, "success");
        fetchYtdSummary();
      } else {
        const err = await res.json();
        showToast(err.error || "Failed to save snapshot", "error");
      }
    } catch (err) {
      showToast("Failed to save snapshot", "error");
    } finally {
      setIsSavingSnapshot(false);
    }
  };

  const handleUnlockSnapshot = async () => {
    if (!ytdData?.snapshotMonth) return;
    setIsSavingSnapshot(true);
    try {
      const res = await fetch(`/api/ytd-summary/snapshot/${ytdData.snapshotMonth}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${localStorage.getItem("token")}` }
      });
      if (res.ok) {
        showToast(`Snapshot unlocked for ${ytdData.snapshotMonth} (showing live data)`, "info");
        fetchYtdSummary();
      } else {
        showToast("Failed to unlock snapshot", "error");
      }
    } catch (err) {
      showToast("Failed to unlock snapshot", "error");
    } finally {
      setIsSavingSnapshot(false);
    }
  };

  useEffect(() => {
    let url = "/api/summary";
    if (startDate && endDate) {
      url += `?startDate=${startDate}&endDate=${endDate}`;
    }
    fetch(url, {
      headers: { Authorization: `Bearer ${localStorage.getItem("token")}` }
    })
    .then(res => res.json())
    .then(data => {
      if (data.totals) {
        setSummary(data);
      } else {
        // Fallback for old data format during transition
        setSummary({
          totals: data,
          weekly: { newIntegration: 0, delayProject: 0, lostLeads: 0, toProduction: 0 },
          weeklyDetails: { newIntegration: [], delayProject: [], lostLeads: [], toProduction: [] },
          graphData: []
        });
      }
    });
  }, [startDate, endDate]);

  const handleExport = async () => {
    setIsExporting(true);
    try {
      await generateWeeklyReport({
        mode: ytdMode === 'ytd_today' ? 'ytd_today' : 'closed_month',
        snapshotMonth: ytdMode === 'snapshot' ? ytdSnapshotMonth : undefined
      });
      showToast("Report generated successfully", "success");
    } catch (error) {
      console.error("Export failed:", error);
      showToast("Failed to generate report. Please try again.", "error");
    } finally {
      setIsExporting(false);
    }
  };

  const todayStr = format(new Date(), 'dd-MMM-yyyy');

  return (
    <div className="max-w-7xl mx-auto">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white tracking-tight">Summary Dashboard</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1 flex items-center gap-1">
            <Calendar className="w-4 h-4" />
            Presentation Date: {todayStr}
          </p>
        </div>
        <div className="flex flex-col sm:flex-row items-center gap-3">
          <div className="flex items-center gap-2 bg-white dark:bg-gray-800 p-2 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm">
            <input 
              type="date" 
              className="bg-transparent border-none text-sm text-gray-700 dark:text-gray-300 focus:ring-0 p-0 cursor-pointer"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
            <span className="text-gray-400">-</span>
            <input 
              type="date" 
              className="bg-transparent border-none text-sm text-gray-700 dark:text-gray-300 focus:ring-0 p-0 cursor-pointer"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
            {(!isDefaultRange) && (
              <button 
                onClick={() => { setStartDate(getStartOfMonth()); setEndDate(getToday()); }}
                className="text-xs text-red-500 hover:text-red-700 ml-2 font-medium"
              >
                Clear
              </button>
            )}
          </div>
          <button
            onClick={handleExport}
            disabled={isExporting}
            className="bg-indigo-600 dark:bg-indigo-500 text-white px-4 py-2 rounded-lg hover:bg-indigo-700 dark:hover:bg-indigo-600 transition-colors text-sm font-medium shadow-sm flex items-center gap-2 disabled:opacity-70 disabled:cursor-not-allowed"
          >
            <Download className="w-4 h-4" />
            {isExporting ? "Generating Report..." : "Export Report (Excel)"}
          </button>
        </div>
      </div>

      {/* Year-To-Date Totals Executive Panel */}
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-6 mb-8">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 mb-6 border-b border-gray-100 dark:border-gray-700">
          <div>
            <div className="flex items-center gap-3 flex-wrap">
              <h2 className="text-lg font-bold text-gray-900 dark:text-white tracking-tight">
                Year-To-Date Totals
              </h2>
              {ytdData && (
                <span className="text-xs font-medium px-2.5 py-1 rounded-md bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300 border border-indigo-100 dark:border-indigo-800">
                  {format(new Date(`${ytdData.periodStart}T00:00:00`), 'MMM d, yyyy')} – {format(new Date(`${ytdData.periodEnd}T00:00:00`), 'MMM d, yyyy')}
                </span>
              )}
              {ytdData?.isSnapshot ? (
                <span className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                  <Lock className="w-3 h-3" />
                  Locked Monthly Snapshot
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-md bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                  Live Calculation
                </span>
              )}
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1.5">
              Updated monthly from Jan 1 through the last closed month. Excludes SMPP. Click any row to view customers.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={ytdMode === 'snapshot' ? `snap:${ytdSnapshotMonth}` : ytdMode}
              onChange={(e) => {
                const val = e.target.value;
                if (val.startsWith('snap:')) {
                  setYtdSnapshotMonth(val.slice(5));
                  setYtdMode('snapshot');
                } else {
                  setYtdSnapshotMonth("");
                  setYtdMode(val as 'closed_month' | 'ytd_today');
                }
              }}
              className="text-xs font-medium bg-gray-50 dark:bg-gray-900 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 rounded-lg px-3 py-2 focus:ring-2 focus:ring-indigo-500"
            >
              <option value="closed_month">Monthly Closed YTD (Jan 1 – Last Month End)</option>
              <option value="ytd_today">YTD Through Today (Live)</option>
              {ytdData?.availableSnapshots?.map((snap: any) => (
                <option key={snap.snapshot_month} value={`snap:${snap.snapshot_month}`}>
                  Snapshot: {snap.snapshot_month} ({snap.period_start} to {snap.period_end})
                </option>
              ))}
            </select>

            {ytdMode !== 'ytd_today' && ytdData && (
              <>
                <button
                  type="button"
                  onClick={handleSaveSnapshot}
                  disabled={isSavingSnapshot}
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-lg border border-indigo-200 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition-colors disabled:opacity-50"
                  title={ytdData.isSnapshot ? "Refresh & re-lock snapshot with current data" : "Save & lock this month's YTD numbers"}
                >
                  {ytdData.isSnapshot ? <RefreshCw className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                  {ytdData.isSnapshot ? "Update Snapshot" : "Lock Snapshot"}
                </button>
                {ytdData.isSnapshot && (
                  <button
                    type="button"
                    onClick={handleUnlockSnapshot}
                    disabled={isSavingSnapshot}
                    className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors disabled:opacity-50"
                    title="Unlock snapshot to revert to live calculation"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    Unlock
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {isYtdLoading && !ytdData ? (
          <div className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
            Loading Year-To-Date totals...
          </div>
        ) : ytdData?.totals ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Tier 1: TOTAL REQUEST */}
            <div className="border border-gray-200 dark:border-gray-700 rounded-xl p-5 bg-gray-50/60 dark:bg-gray-900/30">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <span className="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                    TOTAL REQUEST
                  </span>
                  <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                    All integration requests created in period
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setModalData({ title: `Total Request (${ytdData.periodStart} to ${ytdData.periodEnd})`, customers: ytdData.details?.totalRequest || [], isYtd: true })}
                  className="text-3xl font-extrabold text-gray-900 dark:text-white hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors"
                >
                  {ytdData.totals.totalRequest}
                </button>
              </div>

              {/* Stacked Progress Bar */}
              {ytdData.totals.totalRequest > 0 && (
                <div className="w-full h-2.5 rounded-full overflow-hidden flex bg-gray-200 dark:bg-gray-700 mb-4">
                  <div
                    style={{ width: `${(ytdData.totals.waitingStart / ytdData.totals.totalRequest) * 100}%` }}
                    className="bg-slate-400 dark:bg-slate-500"
                    title={`Waiting Start: ${ytdData.totals.waitingStart}`}
                  />
                  <div
                    style={{ width: `${(ytdData.totals.activeWorking / ytdData.totals.totalRequest) * 100}%` }}
                    className="bg-blue-500"
                    title={`Active Working: ${ytdData.totals.activeWorking}`}
                  />
                  <div
                    style={{ width: `${(ytdData.totals.goSilent / ytdData.totals.totalRequest) * 100}%` }}
                    className="bg-amber-500"
                    title={`Go Silent: ${ytdData.totals.goSilent}`}
                  />
                  <div
                    style={{ width: `${(ytdData.totals.complete / ytdData.totals.totalRequest) * 100}%` }}
                    className="bg-emerald-500"
                    title={`Complete: ${ytdData.totals.complete}`}
                  />
                </div>
              )}

              <div className="space-y-2">
                {[
                  { key: 'waitingStart', label: 'Waiting Start', sub: 'Not yet started', count: ytdData.totals.waitingStart, dot: 'bg-slate-400', text: 'text-slate-700 dark:text-slate-300' },
                  { key: 'activeWorking', label: 'Active Working', sub: 'Currently testing / integrating', count: ytdData.totals.activeWorking, dot: 'bg-blue-500', text: 'text-blue-700 dark:text-blue-300' },
                  { key: 'goSilent', label: 'Go Silent', sub: 'Delay (no reply / confirmed pause) & Expired', count: ytdData.totals.goSilent, dot: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-300' },
                  { key: 'complete', label: 'Complete', sub: 'Live + Pending + Canceled', count: ytdData.totals.complete, dot: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-300' }
                ].map(row => {
                  const pct = ytdData.totals.totalRequest > 0 ? Math.round((row.count / ytdData.totals.totalRequest) * 100) : 0;
                  return (
                    <button
                      key={row.key}
                      type="button"
                      onClick={() => setModalData({ title: `YTD: ${row.label} (${row.count})`, customers: ytdData.details?.[row.key] || [], isYtd: true })}
                      className="w-full flex items-center justify-between p-2.5 rounded-lg bg-white dark:bg-gray-800 border border-gray-200/80 dark:border-gray-700 hover:border-indigo-300 dark:hover:border-indigo-600 transition-colors text-left group"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${row.dot}`} />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">{row.label}</div>
                          <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate">{row.sub}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <span className="text-xs text-gray-400 dark:text-gray-500">{pct}%</span>
                        <span className={`text-base font-bold min-w-[2.2rem] text-right ${row.text}`}>{row.count}</span>
                        <ChevronRight className="w-4 h-4 text-gray-300 group-hover:text-indigo-500 transition-colors" />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Tier 2: COMPLETE Breakdown */}
            <div className="border border-gray-200 dark:border-gray-700 rounded-xl p-5 bg-gray-50/60 dark:bg-gray-900/30 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <span className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      COMPLETE BREAKDOWN
                    </span>
                    <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                      Final outcome of completed requests
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setModalData({ title: `YTD: Complete (${ytdData.totals.complete})`, customers: ytdData.details?.complete || [], isYtd: true })}
                    className="text-3xl font-extrabold text-emerald-700 dark:text-emerald-400 hover:opacity-80 transition-opacity"
                  >
                    {ytdData.totals.complete}
                  </button>
                </div>

                {/* Stacked Progress Bar */}
                {ytdData.totals.complete > 0 && (
                  <div className="w-full h-2.5 rounded-full overflow-hidden flex bg-gray-200 dark:bg-gray-700 mb-4">
                    <div
                      style={{ width: `${(ytdData.totals.live / ytdData.totals.complete) * 100}%` }}
                      className="bg-green-500"
                      title={`Live: ${ytdData.totals.live}`}
                    />
                    <div
                      style={{ width: `${(ytdData.totals.pending / ytdData.totals.complete) * 100}%` }}
                      className="bg-indigo-500"
                      title={`Pending: ${ytdData.totals.pending}`}
                    />
                    <div
                      style={{ width: `${(ytdData.totals.canceled / ytdData.totals.complete) * 100}%` }}
                      className="bg-red-500"
                      title={`Canceled: ${ytdData.totals.canceled}`}
                    />
                  </div>
                )}

                <div className="space-y-2">
                  {[
                    { key: 'live', label: 'Live', sub: 'Production account & traffic in production', count: ytdData.totals.live, dot: 'bg-green-500', text: 'text-green-700 dark:text-green-400' },
                    { key: 'pending', label: 'Pending', sub: 'Completed testing, awaiting production traffic', count: ytdData.totals.pending, dot: 'bg-indigo-500', text: 'text-indigo-700 dark:text-indigo-400' },
                    { key: 'canceled', label: 'Canceled', sub: 'Lost / Canceled projects', count: ytdData.totals.canceled, dot: 'bg-red-500', text: 'text-red-700 dark:text-red-400' }
                  ].map(row => {
                    const pctOfComplete = ytdData.totals.complete > 0 ? Math.round((row.count / ytdData.totals.complete) * 100) : 0;
                    return (
                      <button
                        key={row.key}
                        type="button"
                        onClick={() => setModalData({ title: `YTD Complete: ${row.label} (${row.count})`, customers: ytdData.details?.[row.key] || [], isYtd: true })}
                        className="w-full flex items-center justify-between p-2.5 rounded-lg bg-white dark:bg-gray-800 border border-gray-200/80 dark:border-gray-700 hover:border-indigo-300 dark:hover:border-indigo-600 transition-colors text-left group"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${row.dot}`} />
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">{row.label}</div>
                            <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate">{row.sub}</div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className="text-xs text-gray-400 dark:text-gray-500">{pctOfComplete}%</span>
                          <span className={`text-base font-bold min-w-[2.2rem] text-right ${row.text}`}>{row.count}</span>
                          <ChevronRight className="w-4 h-4 text-gray-300 group-hover:text-indigo-500 transition-colors" />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-4 pt-3 border-t border-gray-200/80 dark:border-gray-700 flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
                <span>
                  Reconciliation: {ytdData.totals.waitingStart} + {ytdData.totals.activeWorking} + {ytdData.totals.goSilent} + ({ytdData.totals.live} + {ytdData.totals.pending} + {ytdData.totals.canceled})
                </span>
                <span className="font-bold text-gray-800 dark:text-gray-200">
                  = {ytdData.totals.totalRequest}
                </span>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
        <StatCard 
          title="New Integrations" 
          total={summary.totals.newIntegration} 
          weekly={summary.weekly.newIntegration} 
          icon={BarChart3} 
          color="bg-blue-500" 
          periodLabel={displayLabel}
          onClickWeekly={() => setModalData({ title: `New Integrations ${modalLabel}`, customers: summary.weeklyDetails.newIntegration })}
          onClickIcon={() => setModalData({ title: "New Integrations Status Summary", totalsByStatus: summary.totalsByStatus?.newIntegration || {} })}
        />
        <StatCard 
          title="Sandbox → Production" 
          total={summary.totals.toProduction} 
          weekly={summary.weekly.toProduction} 
          icon={CheckCircle2} 
          color="bg-green-500" 
          periodLabel={displayLabel}
          onClickWeekly={() => setModalData({ title: `Sandbox → Production ${modalLabel}`, customers: summary.weeklyDetails.toProduction })}
          onClickIcon={() => setModalData({ title: "Sandbox → Production Status Summary", totalsByStatus: summary.totalsByStatus?.toProduction || {} })}
        />
        <StatCard 
          title="Delayed Projects" 
          total={summary.totals.delayProject} 
          weekly={summary.weekly.delayProject} 
          icon={AlertTriangle} 
          color="bg-orange-500" 
          periodLabel={displayLabel}
          onClickWeekly={() => setModalData({ title: `Delayed Projects ${modalLabel}`, customers: summary.weeklyDetails.delayProject })}
          onClickIcon={() => setModalData({ title: "Delayed Projects Status Summary", totalsByStatus: summary.totalsByStatus?.delayProject || {} })}
        />
        <StatCard 
          title="Lost API Leads" 
          total={summary.totals.lostLeads} 
          weekly={summary.weekly.lostLeads} 
          icon={TrendingUp} 
          color="bg-red-500" 
          periodLabel={displayLabel}
          onClickWeekly={() => setModalData({ title: `Lost API Leads ${modalLabel}`, customers: summary.weeklyDetails.lostLeads })}
          onClickIcon={() => setModalData({ title: "Lost API Leads Status Summary", totalsByStatus: summary.totalsByStatus?.lostLeads || {} })}
        />
      </div>

      {modalData && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className={`bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-h-[80vh] flex flex-col ${modalData.isYtd ? 'max-w-xl' : 'max-w-md'}`}>
            <div className="p-4 border-b border-gray-200 dark:border-gray-700 flex justify-between items-center">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white">{modalData.title}</h3>
              <button 
                onClick={() => setModalData(null)}
                className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
              >
                ✕
              </button>
            </div>
            <div className="p-4 overflow-y-auto">
              {modalData.totalsByStatus ? (
                Object.keys(modalData.totalsByStatus).length > 0 ? (
                  <ul className="space-y-2">
                    {Object.entries(modalData.totalsByStatus).map(([status, count]) => (
                      <li key={status} className="p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg text-sm text-gray-800 dark:text-gray-200 border border-gray-100 dark:border-gray-700 flex justify-between items-center">
                        <span className="font-medium">{status}</span>
                        <span className="font-bold text-indigo-600 dark:text-indigo-400">{count as number}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-gray-500 dark:text-gray-400 text-sm text-center py-4">No data available.</p>
                )
              ) : modalData.customers && modalData.customers.length > 0 ? (
                <ul className="space-y-2">
                  {modalData.customers.map((c: any, i: number) => (
                    <li key={i} className="p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg text-sm text-gray-800 dark:text-gray-200 border border-gray-100 dark:border-gray-700 flex justify-between items-center gap-3">
                      <div className="min-w-0">
                        <div className="font-medium truncate">{c.name}</div>
                        {modalData.isYtd && (
                          <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                            {c.pipeline_stage} • Status: <span className="font-medium">{c.status}</span>
                            {c.date_have_traffic && <> • Traffic: {c.date_have_traffic}</>}
                          </div>
                        )}
                      </div>
                      <span className="text-gray-500 text-xs shrink-0">
                        {(() => {
                          const raw = c.create_date || c.date;
                          if (!raw) return '-';
                          const d = typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
                          return isNaN(d.getTime()) ? String(raw) : format(d, 'dd-MMM-yyyy');
                        })()}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-gray-500 dark:text-gray-400 text-sm text-center py-4">No customers in this category for this period.</p>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 p-6">
        <div className="mb-6">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Pipeline Movements</h2>
          <p className="text-sm text-gray-500 mt-1">Tracks new integrations and customers moved to other stages over time.</p>
        </div>
        
        <div className="h-[400px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={summary.graphData}
              margin={{ top: 5, right: 30, left: 20, bottom: summary.graphData.length > 8 ? 40 : 5 }}
            >
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E5E7EB" />
              <XAxis 
                dataKey="date" 
                stroke="#6B7280"
                fontSize={11}
                tickMargin={10}
                angle={summary.graphData.length > 8 ? -45 : 0}
                textAnchor={summary.graphData.length > 8 ? "end" : "middle"}
                height={summary.graphData.length > 8 ? 60 : 30}
                interval="preserveStartEnd"
              />
              <YAxis 
                stroke="#6B7280"
                fontSize={12}
                tickLine={false}
                axisLine={false}
                allowDecimals={false}
              />
              <Tooltip content={<CustomTooltip />} />
              <Legend wrapperStyle={{ paddingTop: '20px' }} />
              <Line type="monotone" name="New Integration" dataKey="newIntegration" stroke="#3B82F6" strokeWidth={summary.graphData.length > 20 ? 2 : 3} dot={{ r: summary.graphData.length > 20 ? 2 : 4 }} activeDot={{ r: 6 }} />
              <Line type="monotone" name="To Production" dataKey="toProduction" stroke="#22C55E" strokeWidth={summary.graphData.length > 20 ? 2 : 3} dot={{ r: summary.graphData.length > 20 ? 2 : 4 }} activeDot={{ r: 6 }} />
              <Line type="monotone" name="Delayed" dataKey="delayProject" stroke="#F97316" strokeWidth={summary.graphData.length > 20 ? 2 : 3} dot={{ r: summary.graphData.length > 20 ? 2 : 4 }} activeDot={{ r: 6 }} />
              <Line type="monotone" name="Lost Leads" dataKey="lostLeads" stroke="#EF4444" strokeWidth={summary.graphData.length > 20 ? 2 : 3} dot={{ r: summary.graphData.length > 20 ? 2 : 4 }} activeDot={{ r: 6 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

function StatCard({ title, total, weekly, icon: Icon, color, onClickWeekly, onClickIcon, periodLabel = "this week" }: any) {
  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 p-6 flex items-center transition-transform hover:-translate-y-1 duration-200">
      <div 
        className={`p-3 rounded-lg ${color} text-white mr-4 shadow-sm ${onClickIcon ? 'cursor-pointer hover:opacity-80' : ''}`}
        onClick={onClickIcon}
      >
        <Icon className="w-6 h-6" />
      </div>
      <div className="flex-1">
        <p className="text-sm font-medium text-gray-500">{title}</p>
        <div className="flex items-baseline gap-2 mt-1">
          <p className="text-3xl font-bold text-gray-900 dark:text-white">{total}</p>
          <p className="text-sm font-medium text-gray-500">Total</p>
        </div>
        <div className="mt-2 text-sm">
          <span 
            className="font-semibold text-indigo-600 dark:text-indigo-400 cursor-pointer"
            onClick={onClickWeekly}
          >
            +{weekly}
          </span>
          <span className="text-gray-500 ml-1">{periodLabel}</span>
        </div>
      </div>
    </div>
  );
}
