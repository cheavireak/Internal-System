import { useState, useEffect, useCallback } from "react";
import { BarChart3, TrendingUp, AlertTriangle, CheckCircle2, Calendar, Download, Lock, Unlock, Search, Check } from "lucide-react";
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

const formatDisplayDate = (raw: string | null | undefined) => {
  if (!raw) return "-";
  const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
  return isNaN(d.getTime()) ? String(raw) : format(d, 'dd-MMM-yyyy');
};

type YtdFilterKey = 'totalRequest' | 'waitingStart' | 'activeWorking' | 'goSilent' | 'complete' | 'live' | 'pending' | 'canceled';

export default function Dashboard() {
  const [activeView, setActiveView] = useState<'summary' | 'ytd'>('summary');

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
  const [modalData, setModalData] = useState<{ title: string; customers?: any[]; totalsByStatus?: Record<string, number> } | null>(null);
  const { showToast } = useToast();

  // YTD Totals View state
  const [ytdMode, setYtdMode] = useState<'closed_month' | 'ytd_today' | 'snapshot'>('closed_month');
  const [ytdSnapshotMonth, setYtdSnapshotMonth] = useState<string>("");
  const [ytdData, setYtdData] = useState<any>(null);
  const [isYtdLoading, setIsYtdLoading] = useState(false);
  const [isSavingSnapshot, setIsSavingSnapshot] = useState(false);
  const [ytdFilter, setYtdFilter] = useState<YtdFilterKey>('totalRequest');
  const [ytdSearch, setYtdSearch] = useState('');
  const [editingRequests, setEditingRequests] = useState<Record<number, string>>({});
  const [savingCustomerId, setSavingCustomerId] = useState<number | null>(null);

  const isDefaultRange = startDate === getStartOfMonth() && endDate === getToday();
  const currentMonthName = new Date().toLocaleString('default', { month: 'long' });
  const displayLabel = isDefaultRange ? `this month (${currentMonthName})` : (startDate && endDate ? `${format(new Date(startDate), 'MMM d')} - ${format(new Date(endDate), 'MMM d')}` : `this month (${currentMonthName})`);
  const modalLabel = isDefaultRange ? "This Month" : (startDate && endDate ? "in Selected Range" : "This Month");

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
          setSummary({
            totals: data,
            weekly: { newIntegration: 0, delayProject: 0, lostLeads: 0, toProduction: 0 },
            weeklyDetails: { newIntegration: [], delayProject: [], lostLeads: [], toProduction: [] },
            graphData: []
          });
        }
      });
  }, [startDate, endDate]);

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
          setEditingRequests({});
        }
      })
      .catch(err => console.error("Failed to fetch YTD summary:", err))
      .finally(() => setIsYtdLoading(false));
  }, [ytdMode, ytdSnapshotMonth]);

  useEffect(() => {
    if (activeView === 'ytd') {
      fetchYtdSummary();
    }
  }, [activeView, fetchYtdSummary]);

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
        showToast(`Saved snapshot for ${ytdData.snapshotMonth}`, "success");
        fetchYtdSummary();
      } else {
        const err = await res.json();
        showToast(err.error || "Failed to save snapshot", "error");
      }
    } catch {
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
        showToast(`Snapshot unlocked`, "info");
        fetchYtdSummary();
      } else {
        showToast("Failed to unlock snapshot", "error");
      }
    } catch {
      showToast("Failed to unlock snapshot", "error");
    } finally {
      setIsSavingSnapshot(false);
    }
  };

  const handleUpdateCustomerYtd = async (customerId: number, payload: { api_requests?: number; is_silent?: boolean }) => {
    if (ytdData?.isSnapshot) {
      showToast("Unlock snapshot first to edit live records", "info");
      return;
    }
    setSavingCustomerId(customerId);
    try {
      const res = await fetch(`/api/customers/${customerId}/ytd-meta`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${localStorage.getItem("token")}`
        },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        fetchYtdSummary();
      } else {
        const err = await res.json();
        showToast(err.error || "Failed to update", "error");
      }
    } catch {
      showToast("Failed to update customer", "error");
    } finally {
      setSavingCustomerId(null);
    }
  };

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

  const ytdRows: any[] = ytdData?.details?.[ytdFilter] || [];
  const filteredYtdRows = ytdSearch.trim()
    ? ytdRows.filter(r =>
        (r.name || "").toLowerCase().includes(ytdSearch.trim().toLowerCase()) ||
        (r.status || "").toLowerCase().includes(ytdSearch.trim().toLowerCase()) ||
        (r.pipeline_stage || "").toLowerCase().includes(ytdSearch.trim().toLowerCase())
      )
    : ytdRows;

  return (
    <div className="max-w-7xl mx-auto">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white tracking-tight">
              {activeView === 'summary' ? 'Summary Dashboard' : 'Year-To-Date Totals'}
            </h1>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1 flex items-center gap-1">
              <Calendar className="w-4 h-4" />
              {activeView === 'summary'
                ? `Presentation Date: ${todayStr}`
                : ytdData
                  ? `${formatDisplayDate(ytdData.periodStart)} – ${formatDisplayDate(ytdData.periodEnd)}`
                  : `Presentation Date: ${todayStr}`
              }
            </p>
          </div>

          <div className="inline-flex bg-gray-100 dark:bg-gray-800 p-1 rounded-lg border border-gray-200 dark:border-gray-700 self-start">
            <button
              type="button"
              onClick={() => setActiveView('summary')}
              className={`px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${
                activeView === 'summary'
                  ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              Summary
            </button>
            <button
              type="button"
              onClick={() => setActiveView('ytd')}
              className={`px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${
                activeView === 'ytd'
                  ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              YTD Totals
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-center gap-3">
          {activeView === 'summary' ? (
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
          ) : (
            <div className="flex items-center gap-2">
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
                className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-sm text-gray-700 dark:text-gray-200 rounded-lg px-3 py-2 shadow-sm focus:ring-2 focus:ring-indigo-500"
              >
                <option value="closed_month">Monthly YTD (Jan 1 – Last Month End)</option>
                <option value="ytd_today">YTD Through Today</option>
                {ytdData?.availableSnapshots?.map((snap: any) => (
                  <option key={snap.snapshot_month} value={`snap:${snap.snapshot_month}`}>
                    Snapshot: {snap.snapshot_month}
                  </option>
                ))}
              </select>

              {ytdMode !== 'ytd_today' && ytdData && (
                ytdData.isSnapshot ? (
                  <button
                    type="button"
                    onClick={handleUnlockSnapshot}
                    disabled={isSavingSnapshot}
                    className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 px-3 py-2 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 text-sm font-medium flex items-center gap-1.5 shadow-sm"
                  >
                    <Unlock className="w-4 h-4" />
                    Unlock
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleSaveSnapshot}
                    disabled={isSavingSnapshot}
                    className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 px-3 py-2 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 text-sm font-medium flex items-center gap-1.5 shadow-sm"
                  >
                    <Lock className="w-4 h-4" />
                    Lock Month
                  </button>
                )
              )}
            </div>
          )}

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

      {activeView === 'summary' ? (
        <>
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

          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-6">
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
        </>
      ) : (
        <div className="space-y-6">
          {isYtdLoading && !ytdData ? (
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-12 text-center text-sm text-gray-500">
              Loading...
            </div>
          ) : ytdData?.totals ? (
            <>
              {/* Clean 2-Card Summary */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* TOTAL REQUEST */}
                <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-6">
                  <div className="flex items-baseline justify-between pb-4 mb-4 border-b border-gray-100 dark:border-gray-700">
                    <div>
                      <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                        Total Request
                      </h2>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                        API Requests: <span className="font-semibold text-gray-900 dark:text-white">{(ytdData.totals.apiRequests?.total || 0).toLocaleString()}</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setYtdFilter('totalRequest')}
                      className="text-3xl font-bold text-gray-900 dark:text-white hover:text-indigo-600 dark:hover:text-indigo-400"
                    >
                      {ytdData.totals.totalRequest}
                    </button>
                  </div>

                  <div className="space-y-2">
                    {[
                      { key: 'waitingStart' as YtdFilterKey, label: 'Waiting Start', count: ytdData.totals.waitingStart, reqs: ytdData.totals.apiRequests?.waitingStart || 0 },
                      { key: 'activeWorking' as YtdFilterKey, label: 'Active Working', count: ytdData.totals.activeWorking, reqs: ytdData.totals.apiRequests?.activeWorking || 0 },
                      { key: 'goSilent' as YtdFilterKey, label: 'Go Silent', count: ytdData.totals.goSilent, reqs: ytdData.totals.apiRequests?.goSilent || 0 },
                      { key: 'complete' as YtdFilterKey, label: 'Complete', count: ytdData.totals.complete, reqs: ytdData.totals.apiRequests?.complete || 0 }
                    ].map(row => (
                      <button
                        key={row.key}
                        type="button"
                        onClick={() => setYtdFilter(row.key)}
                        className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm transition-colors ${
                          ytdFilter === row.key
                            ? 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 font-semibold'
                            : 'hover:bg-gray-50 dark:hover:bg-gray-700/50 text-gray-700 dark:text-gray-300'
                        }`}
                      >
                        <span>{row.label}</span>
                        <div className="flex items-center gap-4">
                          <span className="text-xs text-gray-400 dark:text-gray-500">
                            {row.reqs.toLocaleString()} req
                          </span>
                          <span className="font-bold text-gray-900 dark:text-white min-w-[2rem] text-right">
                            {row.count}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* COMPLETE */}
                <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-6">
                  <div className="flex items-baseline justify-between pb-4 mb-4 border-b border-gray-100 dark:border-gray-700">
                    <div>
                      <h2 className="text-sm font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                        Complete
                      </h2>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                        API Requests: <span className="font-semibold text-gray-900 dark:text-white">{(ytdData.totals.apiRequests?.complete || 0).toLocaleString()}</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setYtdFilter('complete')}
                      className="text-3xl font-bold text-gray-900 dark:text-white hover:text-indigo-600 dark:hover:text-indigo-400"
                    >
                      {ytdData.totals.complete}
                    </button>
                  </div>

                  <div className="space-y-2">
                    {[
                      { key: 'live' as YtdFilterKey, label: 'Live', count: ytdData.totals.live, reqs: ytdData.totals.apiRequests?.live || 0 },
                      { key: 'pending' as YtdFilterKey, label: 'Pending', count: ytdData.totals.pending, reqs: ytdData.totals.apiRequests?.pending || 0 },
                      { key: 'canceled' as YtdFilterKey, label: 'Canceled', count: ytdData.totals.canceled, reqs: ytdData.totals.apiRequests?.canceled || 0 }
                    ].map(row => (
                      <button
                        key={row.key}
                        type="button"
                        onClick={() => setYtdFilter(row.key)}
                        className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm transition-colors ${
                          ytdFilter === row.key
                            ? 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 font-semibold'
                            : 'hover:bg-gray-50 dark:hover:bg-gray-700/50 text-gray-700 dark:text-gray-300'
                        }`}
                      >
                        <span>{row.label}</span>
                        <div className="flex items-center gap-4">
                          <span className="text-xs text-gray-400 dark:text-gray-500">
                            {row.reqs.toLocaleString()} req
                          </span>
                          <span className="font-bold text-gray-900 dark:text-white min-w-[2rem] text-right">
                            {row.count}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Customer Sandbox Detail Table */}
              <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
                <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { key: 'totalRequest', label: 'All' },
                        { key: 'waitingStart', label: 'Waiting Start' },
                        { key: 'activeWorking', label: 'Active Working' },
                        { key: 'goSilent', label: 'Go Silent' },
                        { key: 'complete', label: 'Complete' },
                        { key: 'live', label: 'Live' },
                        { key: 'pending', label: 'Pending' },
                        { key: 'canceled', label: 'Canceled' }
                      ] as { key: YtdFilterKey; label: string }[]
                    ).map(tab => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => setYtdFilter(tab.key)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                          ytdFilter === tab.key
                            ? 'bg-indigo-600 text-white'
                            : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                        }`}
                      >
                        {tab.label} ({ytdData.totals[tab.key] ?? 0})
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full sm:w-64">
                    <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="Search customer..."
                      value={ytdSearch}
                      onChange={e => setYtdSearch(e.target.value)}
                      className="w-full pl-9 pr-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-900 text-gray-900 dark:text-white focus:ring-1 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                    <thead className="bg-gray-50 dark:bg-gray-900/50">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">Create Date</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">Customer</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">Stage</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">Status</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">API Requests</th>
                        <th className="px-4 py-3 text-center text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">Silent</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                      {filteredYtdRows.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-sm text-gray-500 dark:text-gray-400">
                            No customers found.
                          </td>
                        </tr>
                      ) : (
                        filteredYtdRows.map(c => {
                          const inputVal = editingRequests[c.id] !== undefined ? editingRequests[c.id] : String(c.api_requests ?? 0);
                          const isDirty = editingRequests[c.id] !== undefined && Number(editingRequests[c.id]) !== Number(c.api_requests ?? 0);

                          return (
                            <tr key={c.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/40">
                              <td className="px-4 py-3 text-sm text-gray-500 dark:text-gray-400 whitespace-nowrap">
                                {formatDisplayDate(c.create_date)}
                              </td>
                              <td className="px-4 py-3 text-sm font-medium text-gray-900 dark:text-white">
                                {c.name}
                              </td>
                              <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300 whitespace-nowrap">
                                {c.pipeline_stage}
                              </td>
                              <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300 whitespace-nowrap">
                                {c.status}
                              </td>
                              <td className="px-4 py-3 text-sm whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="number"
                                    min={0}
                                    disabled={ytdData.isSnapshot || savingCustomerId === c.id}
                                    value={inputVal}
                                    onChange={(e) => setEditingRequests(prev => ({ ...prev, [c.id]: e.target.value }))}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        handleUpdateCustomerYtd(c.id, { api_requests: Number(inputVal) || 0 });
                                      }
                                    }}
                                    className="w-24 px-2 py-1 border border-gray-300 dark:border-gray-600 rounded text-sm bg-white dark:bg-gray-900 text-gray-900 dark:text-white disabled:opacity-60"
                                  />
                                  {isDirty && (
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateCustomerYtd(c.id, { api_requests: Number(inputVal) || 0 })}
                                      className="p-1 text-green-600 hover:text-green-700 dark:text-green-400"
                                      title="Save API Requests"
                                    >
                                      <Check className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>
                              </td>
                              <td className="px-4 py-3 text-center whitespace-nowrap">
                                <input
                                  type="checkbox"
                                  disabled={ytdData.isSnapshot || savingCustomerId === c.id}
                                  checked={Boolean(c.is_silent)}
                                  onChange={(e) => handleUpdateCustomerYtd(c.id, { is_silent: e.target.checked })}
                                  className="h-4 w-4 text-indigo-600 border-gray-300 rounded focus:ring-indigo-500 cursor-pointer disabled:opacity-60"
                                />
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}

      {modalData && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl max-w-md w-full max-h-[80vh] flex flex-col">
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
                    <li key={i} className="p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg text-sm text-gray-800 dark:text-gray-200 border border-gray-100 dark:border-gray-700 flex justify-between items-center">
                      <span className="font-medium">{c.name}</span>
                      <span className="text-gray-500 text-xs">{format(new Date(c.date), 'dd-MMM-yyyy')}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-gray-500 dark:text-gray-400 text-sm text-center py-4">No customers moved to this stage in this period.</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({ title, total, weekly, icon: Icon, color, onClickWeekly, onClickIcon, periodLabel = "this week" }: any) {
  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-6 flex items-center transition-transform hover:-translate-y-1 duration-200">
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
