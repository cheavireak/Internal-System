import { useState, useEffect, useCallback } from "react";
import { BarChart3, TrendingUp, AlertTriangle, CheckCircle2, Calendar, Download, Search, Check, X } from "lucide-react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts';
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

type StageKey = 'NewIntegration' | 'SandboxToProduction' | 'Delay' | 'Lost';

const STAGE_TITLES: Record<StageKey, string> = {
  NewIntegration: 'New Integrations',
  SandboxToProduction: 'Sandbox → Production',
  Delay: 'Delayed Projects',
  Lost: 'Lost API Leads'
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
  const [modalData, setModalData] = useState<{ title: string; customers?: any[] } | null>(null);
  const { showToast } = useToast();

  // Stage detail popup state
  const [activeStageModal, setActiveStageModal] = useState<StageKey | null>(null);
  const [stageDetail, setStageDetail] = useState<any>(null);
  const [isStageLoading, setIsStageLoading] = useState(false);
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [stageSearch, setStageSearch] = useState('');
  const [editingRequests, setEditingRequests] = useState<Record<number, string>>({});
  const [savingCustomerId, setSavingCustomerId] = useState<number | null>(null);
  const [pipelineCardView, setPipelineCardView] = useState<'movements' | 'summary'>('movements');

  const isDefaultRange = startDate === getStartOfMonth() && endDate === getToday();
  const currentMonthName = new Date().toLocaleString('default', { month: 'long' });
  const displayLabel = isDefaultRange ? `this month (${currentMonthName})` : (startDate && endDate ? `${format(new Date(startDate), 'MMM d')} - ${format(new Date(endDate), 'MMM d')}` : `this month (${currentMonthName})`);
  const modalLabel = isDefaultRange ? "This Month" : (startDate && endDate ? "in Selected Range" : "This Month");

  const fetchSummary = useCallback(() => {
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

  useEffect(() => {
    fetchSummary();
  }, [fetchSummary]);

  const fetchStageDetail = useCallback(async (stage: StageKey) => {
    setIsStageLoading(true);
    try {
      const qs = endDate ? `?endDate=${endDate}` : '';
      const res = await fetch(`/api/stage-detail/${stage}${qs}`, {
        headers: { Authorization: `Bearer ${localStorage.getItem("token")}` }
      });
      if (res.ok) {
        const data = await res.json();
        setStageDetail(data);
        setEditingRequests({});
      }
    } catch (err) {
      console.error("Failed to fetch stage detail:", err);
    } finally {
      setIsStageLoading(false);
    }
  }, [endDate]);

  const handleOpenStagePanel = (stage: StageKey) => {
    setActiveStageModal(stage);
    setStageFilter('all');
    setStageSearch('');
    setStageDetail(null);
    fetchStageDetail(stage);
  };

  const handleUpdateCustomerMeta = async (customerId: number, payload: { api_requests?: number; is_silent?: boolean }) => {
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
        if (activeStageModal) {
          await fetchStageDetail(activeStageModal);
        }
        fetchSummary();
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
      await generateWeeklyReport();
      showToast("Report generated successfully", "success");
    } catch (error) {
      console.error("Export failed:", error);
      showToast("Failed to generate report. Please try again.", "error");
    } finally {
      setIsExporting(false);
    }
  };

  const todayStr = format(new Date(), 'dd-MMM-yyyy');

  const getStageTabs = () => {
    if (!stageDetail) return [];
    if (stageDetail.stage === 'NewIntegration') {
      return [
        { key: 'all', label: 'All', count: stageDetail.totalCustomers },
        { key: 'waitingStart', label: 'Waiting Start', count: stageDetail.breakdown?.waitingStart || 0 },
        { key: 'activeWorking', label: 'Active Working', count: stageDetail.breakdown?.activeWorking || 0 },
        { key: 'completed', label: 'Completed', count: stageDetail.breakdown?.completed || 0 },
        { key: 'goSilent', label: 'Go Silent', count: stageDetail.breakdown?.goSilent || 0 }
      ];
    }
    if (stageDetail.stage === 'SandboxToProduction') {
      return [
        { key: 'all', label: 'All', count: stageDetail.totalCustomers },
        { key: 'live', label: 'Live', count: stageDetail.breakdown?.live || 0 },
        { key: 'goSilent', label: 'Go Silent', count: stageDetail.breakdown?.goSilent || 0 }
      ];
    }
    const statusTabs = Object.entries(stageDetail.statusCounts || {}).map(([status, count]) => ({
      key: `status:${status}`,
      label: status,
      count: count as number
    }));
    return [
      { key: 'all', label: 'All', count: stageDetail.totalCustomers },
      ...statusTabs
    ];
  };

  const filteredStageCustomers = (stageDetail?.customers || []).filter((c: any) => {
    if (stageFilter !== 'all') {
      if (stageFilter.startsWith('status:')) {
        const targetStatus = stageFilter.slice(7);
        if (c.status !== targetStatus) return false;
      } else if (c.category !== stageFilter) {
        return false;
      }
    }
    if (stageSearch.trim()) {
      const q = stageSearch.trim().toLowerCase();
      return (
        (c.customer_name || '').toLowerCase().includes(q) ||
        (c.status || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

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

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
        <StatCard
          title="New Integrations"
          total={summary.totals.newIntegration}
          weekly={summary.weekly.newIntegration}
          icon={BarChart3}
          color="bg-blue-500"
          periodLabel={displayLabel}
          onClickCard={() => handleOpenStagePanel('NewIntegration')}
          onClickWeekly={() => setModalData({ title: `New Integrations ${modalLabel}`, customers: summary.weeklyDetails.newIntegration })}
        />
        <StatCard
          title="Sandbox → Production"
          total={summary.totals.toProduction}
          weekly={summary.weekly.toProduction}
          icon={CheckCircle2}
          color="bg-green-500"
          periodLabel={displayLabel}
          onClickCard={() => handleOpenStagePanel('SandboxToProduction')}
          onClickWeekly={() => setModalData({ title: `Sandbox → Production ${modalLabel}`, customers: summary.weeklyDetails.toProduction })}
        />
        <StatCard
          title="Delayed Projects"
          total={summary.totals.delayProject}
          weekly={summary.weekly.delayProject}
          icon={AlertTriangle}
          color="bg-orange-500"
          periodLabel={displayLabel}
          onClickCard={() => handleOpenStagePanel('Delay')}
          onClickWeekly={() => setModalData({ title: `Delayed Projects ${modalLabel}`, customers: summary.weeklyDetails.delayProject })}
        />
        <StatCard
          title="Lost API Leads"
          total={summary.totals.lostLeads}
          weekly={summary.weekly.lostLeads}
          icon={TrendingUp}
          color="bg-red-500"
          periodLabel={displayLabel}
          onClickCard={() => handleOpenStagePanel('Lost')}
          onClickWeekly={() => setModalData({ title: `Lost API Leads ${modalLabel}`, customers: summary.weeklyDetails.lostLeads })}
        />
      </div>

      {/* Stage Detail Popup Modal */}
      {activeStageModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl border border-gray-200 dark:border-gray-700 w-full max-w-4xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
              <div className="flex items-center gap-4">
                <h3 className="text-lg font-bold text-gray-900 dark:text-white">
                  {STAGE_TITLES[activeStageModal]}
                </h3>
                {stageDetail && (
                  <div className="flex items-center gap-3 text-sm text-gray-500 dark:text-gray-400">
                    <span>Total: <strong className="text-gray-900 dark:text-white">{stageDetail.totalCustomers}</strong></span>
                    <span>•</span>
                    <span>API Requests: <strong className="text-indigo-600 dark:text-indigo-400">{(stageDetail.totalApiRequests || 0).toLocaleString()}</strong></span>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setActiveStageModal(null)}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {isStageLoading ? (
              <div className="p-12 text-center text-sm text-gray-500 dark:text-gray-400">
                Loading...
              </div>
            ) : stageDetail ? (
              <>
                <div className="px-6 py-3 border-b border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {getStageTabs().map(tab => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => setStageFilter(tab.key)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                          stageFilter === tab.key
                            ? 'bg-indigo-600 text-white'
                            : 'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
                        }`}
                      >
                        {tab.label} ({tab.count})
                      </button>
                    ))}
                  </div>
                  <div className="relative w-full sm:w-56">
                    <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="Search customer..."
                      value={stageSearch}
                      onChange={e => setStageSearch(e.target.value)}
                      className="w-full pl-9 pr-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-1 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto">
                  <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                    <thead className="bg-gray-50 dark:bg-gray-900/50 sticky top-0">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">Create Date</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">Customer</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">Status</th>
                        {activeStageModal === 'SandboxToProduction' && (
                          <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">Traffic Date</th>
                        )}
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">API Requests</th>
                        {activeStageModal !== 'Lost' && (
                          <th className="px-4 py-3 text-center text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">Silent</th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 dark:divide-gray-700 bg-white dark:bg-gray-800">
                      {filteredStageCustomers.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-sm text-gray-500 dark:text-gray-400">
                            No records found.
                          </td>
                        </tr>
                      ) : (
                        filteredStageCustomers.map((c: any) => {
                          const inputVal = editingRequests[c.id] !== undefined ? editingRequests[c.id] : String(c.api_requests ?? 0);
                          const isDirty = editingRequests[c.id] !== undefined && Number(editingRequests[c.id]) !== Number(c.api_requests ?? 0);

                          return (
                            <tr key={c.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/40">
                              <td className="px-4 py-3 text-sm text-gray-500 dark:text-gray-400 whitespace-nowrap">
                                {formatDisplayDate(c.create_date)}
                              </td>
                              <td className="px-4 py-3 text-sm font-medium text-gray-900 dark:text-white">
                                {c.customer_name}
                              </td>
                              <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300 whitespace-nowrap">
                                {c.status}
                              </td>
                              {activeStageModal === 'SandboxToProduction' && (
                                <td className="px-4 py-3 text-sm text-gray-500 dark:text-gray-400 whitespace-nowrap">
                                  {formatDisplayDate(c.date_have_traffic)}
                                </td>
                              )}
                              <td className="px-4 py-3 text-sm whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="number"
                                    min={0}
                                    disabled={savingCustomerId === c.id}
                                    value={inputVal}
                                    onChange={(e) => setEditingRequests(prev => ({ ...prev, [c.id]: e.target.value }))}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        handleUpdateCustomerMeta(c.id, { api_requests: Number(inputVal) || 0 });
                                      }
                                    }}
                                    className="w-24 px-2 py-1 border border-gray-300 dark:border-gray-600 rounded text-sm bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                                  />
                                  {isDirty && (
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateCustomerMeta(c.id, { api_requests: Number(inputVal) || 0 })}
                                      className="p-1 text-green-600 hover:text-green-700 dark:text-green-400"
                                      title="Save"
                                    >
                                      <Check className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>
                              </td>
                              {activeStageModal !== 'Lost' && (
                                <td className="px-4 py-3 text-center whitespace-nowrap">
                                  <input
                                    type="checkbox"
                                    disabled={savingCustomerId === c.id}
                                    checked={Boolean(c.is_silent)}
                                    onChange={(e) => handleUpdateCustomerMeta(c.id, { is_silent: e.target.checked })}
                                    className="h-4 w-4 text-indigo-600 border-gray-300 rounded focus:ring-indigo-500 cursor-pointer"
                                  />
                                </td>
                              )}
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="px-6 py-3 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/50 flex items-center justify-between">
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    Showing {filteredStageCustomers.length} of {stageDetail.totalCustomers}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveStageModal(null)}
                    className="px-4 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                  >
                    Close
                  </button>
                </div>
              </>
            ) : null}
          </div>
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
              {modalData.customers && modalData.customers.length > 0 ? (
                <ul className="space-y-2">
                  {modalData.customers.map((c: any, i: number) => (
                    <li key={i} className="p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg text-sm text-gray-800 dark:text-gray-200 border border-gray-100 dark:border-gray-700 flex justify-between items-center gap-3">
                      <div className="min-w-0">
                        <div className="font-medium truncate">{c.name}</div>
                        {(c.stage || c.status) && (
                          <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                            {c.stage}{c.status ? ` • ${c.status}` : ''}
                          </div>
                        )}
                      </div>
                      <span className="text-gray-500 text-xs shrink-0">{formatDisplayDate(c.date)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-gray-500 dark:text-gray-400 text-sm text-center py-4">No customers found.</p>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              {pipelineCardView === 'movements' ? 'Pipeline Movements' : 'Pipeline Summary'}
            </h2>
            <p className="text-sm text-gray-500 mt-1">
              {pipelineCardView === 'movements'
                ? 'Tracks new integrations and customers moved to other stages over time.'
                : 'Total customer summary and completion breakdown across all pipeline stages.'}
            </p>
          </div>

          <div className="inline-flex bg-gray-100 dark:bg-gray-900 p-1 rounded-lg border border-gray-200 dark:border-gray-700 self-start">
            <button
              type="button"
              onClick={() => setPipelineCardView('movements')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                pipelineCardView === 'movements'
                  ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              Movements
            </button>
            <button
              type="button"
              onClick={() => setPipelineCardView('summary')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                pipelineCardView === 'summary'
                  ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              Pipeline Summary
            </button>
          </div>
        </div>

        {pipelineCardView === 'movements' ? (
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
        ) : (() => {
          const ps = summary.pipelineSummary || {
            totalCustomers: 0,
            totalApiRequests: 0,
            totalCompleted: {
              count: 0,
              percentage: 0,
              customers: [],
              breakdown: {
                liveProduction: { count: 0, percentage: 0, customers: [] },
                completedStatus: { count: 0, percentage: 0, customers: [] }
              }
            },
            inProgress: { count: 0, percentage: 0, customers: [] },
            pendingDelay: { count: 0, percentage: 0, customers: [] },
            cancelLost: { count: 0, percentage: 0, customers: [] }
          };

          const chartData = [
            { name: 'Total Completed', value: ps.totalCompleted.count, percentage: ps.totalCompleted.percentage, color: '#22C55E' },
            { name: 'In Progress', value: ps.inProgress.count, percentage: ps.inProgress.percentage, color: '#3B82F6' },
            { name: 'Pending (Delayed)', value: ps.pendingDelay.count, percentage: ps.pendingDelay.percentage, color: '#F97316' },
            { name: 'Cancel / Lost', value: ps.cancelLost.count, percentage: ps.cancelLost.percentage, color: '#EF4444' }
          ].filter(d => d.value > 0);

          return (
            <div className="space-y-6">
              {/* Top 5 Summary Cards */}
              <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                <div className="p-4 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-900/40">
                  <div className="text-xs font-medium text-gray-500 dark:text-gray-400">Total Customers</div>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="text-2xl font-bold text-gray-900 dark:text-white">{ps.totalCustomers}</span>
                    <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">100%</span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-gray-400">All pipeline stages</div>
                </div>

                <button
                  type="button"
                  onClick={() => setModalData({ title: `Total Completed (${ps.totalCompleted.count})`, customers: ps.totalCompleted.customers })}
                  className="p-4 rounded-xl border border-green-200 dark:border-green-900/50 bg-green-50/50 dark:bg-green-900/10 text-left hover:border-green-400 transition-colors"
                >
                  <div className="text-xs font-medium text-green-700 dark:text-green-400">Total Completed</div>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="text-2xl font-bold text-gray-900 dark:text-white">{ps.totalCompleted.count}</span>
                    <span className="text-sm font-bold text-green-600 dark:text-green-400">{ps.totalCompleted.percentage}%</span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-gray-500 dark:text-gray-400">
                    Live: {ps.totalCompleted.breakdown.liveProduction.count} • Status Completed: {ps.totalCompleted.breakdown.completedStatus.count}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setModalData({ title: `In Progress — New Integration (${ps.inProgress.count})`, customers: ps.inProgress.customers })}
                  className="p-4 rounded-xl border border-blue-200 dark:border-blue-900/50 bg-blue-50/50 dark:bg-blue-900/10 text-left hover:border-blue-400 transition-colors"
                >
                  <div className="text-xs font-medium text-blue-700 dark:text-blue-400">In Progress</div>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="text-2xl font-bold text-gray-900 dark:text-white">{ps.inProgress.count}</span>
                    <span className="text-sm font-bold text-blue-600 dark:text-blue-400">{ps.inProgress.percentage}%</span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-gray-500 dark:text-gray-400">Testing / Not yet</div>
                </button>

                <button
                  type="button"
                  onClick={() => setModalData({ title: `Pending — Delayed Projects (${ps.pendingDelay.count})`, customers: ps.pendingDelay.customers })}
                  className="p-4 rounded-xl border border-orange-200 dark:border-orange-900/50 bg-orange-50/50 dark:bg-orange-900/10 text-left hover:border-orange-400 transition-colors"
                >
                  <div className="text-xs font-medium text-orange-700 dark:text-orange-400">Pending (Delay)</div>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="text-2xl font-bold text-gray-900 dark:text-white">{ps.pendingDelay.count}</span>
                    <span className="text-sm font-bold text-orange-600 dark:text-orange-400">{ps.pendingDelay.percentage}%</span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-gray-500 dark:text-gray-400">Delayed Projects</div>
                </button>

                <button
                  type="button"
                  onClick={() => setModalData({ title: `Cancel / Lost (${ps.cancelLost.count})`, customers: ps.cancelLost.customers })}
                  className="p-4 rounded-xl border border-red-200 dark:border-red-900/50 bg-red-50/50 dark:bg-red-900/10 text-left hover:border-red-400 transition-colors"
                >
                  <div className="text-xs font-medium text-red-700 dark:text-red-400">Cancel / Lost</div>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="text-2xl font-bold text-gray-900 dark:text-white">{ps.cancelLost.count}</span>
                    <span className="text-sm font-bold text-red-600 dark:text-red-400">{ps.cancelLost.percentage}%</span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-gray-500 dark:text-gray-400">Lost API Leads</div>
                </button>
              </div>

              {/* Donut Chart + Detailed Breakdown */}
              <div className="grid grid-cols-1 lg:grid-cols-5 gap-6 items-center">
                <div className="lg:col-span-2 h-[280px] flex items-center justify-center relative">
                  {chartData.length > 0 ? (
                    <>
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={chartData}
                            dataKey="value"
                            nameKey="name"
                            cx="50%"
                            cy="50%"
                            innerRadius={70}
                            outerRadius={102}
                            paddingAngle={2}
                          >
                            {chartData.map((entry, idx) => (
                              <Cell key={idx} fill={entry.color} />
                            ))}
                          </Pie>
                          <Tooltip
                            formatter={(value: any, name: any, props: any) => [
                              `${value} (${props?.payload?.percentage ?? 0}%)`,
                              name
                            ]}
                          />
                        </PieChart>
                      </ResponsiveContainer>
                      <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                        <span className="text-2xl font-bold text-gray-900 dark:text-white">{ps.totalCustomers}</span>
                        <span className="text-xs text-gray-500 dark:text-gray-400">Total</span>
                      </div>
                    </>
                  ) : (
                    <p className="text-sm text-gray-500 dark:text-gray-400">No pipeline data available.</p>
                  )}
                </div>

                <div className="lg:col-span-3 space-y-3">
                  {/* Total Completed (Live Production + Status Completed) */}
                  <div className="p-3.5 rounded-lg border border-gray-200 dark:border-gray-700">
                    <button
                      type="button"
                      onClick={() => setModalData({ title: `Total Completed (${ps.totalCompleted.count})`, customers: ps.totalCompleted.customers })}
                      className="w-full text-left"
                    >
                      <div className="flex items-center justify-between text-sm mb-2">
                        <div className="flex items-center gap-2">
                          <span className="w-3 h-3 rounded-full bg-green-500" />
                          <span className="font-semibold text-gray-900 dark:text-white">Total Completed (Live + Completed)</span>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-bold text-gray-900 dark:text-white">{ps.totalCompleted.count}</span>
                          <span className="text-xs font-semibold text-green-600 dark:text-green-400 w-12 text-right">{ps.totalCompleted.percentage}%</span>
                        </div>
                      </div>
                      <div className="w-full h-2 bg-gray-100 dark:bg-gray-700 rounded-full overflow-hidden">
                        <div className="h-full bg-green-500 rounded-full" style={{ width: `${ps.totalCompleted.percentage}%` }} />
                      </div>
                    </button>

                    <div className="mt-3 pt-2.5 border-t border-gray-100 dark:border-gray-700 grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setModalData({ title: `Live Production (${ps.totalCompleted.breakdown.liveProduction.count})`, customers: ps.totalCompleted.breakdown.liveProduction.customers })}
                        className="flex items-center justify-between px-3 py-1.5 rounded bg-green-50/70 dark:bg-green-900/20 hover:bg-green-100/70 dark:hover:bg-green-900/30 text-xs transition-colors"
                      >
                        <span className="text-gray-700 dark:text-gray-300 font-medium">Live Production (Sandbox → Prod)</span>
                        <span className="font-semibold text-gray-900 dark:text-white">
                          {ps.totalCompleted.breakdown.liveProduction.count}{' '}
                          <span className="text-green-600 dark:text-green-400 font-normal">({ps.totalCompleted.breakdown.liveProduction.percentage}%)</span>
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setModalData({ title: `Status: Completed (${ps.totalCompleted.breakdown.completedStatus.count})`, customers: ps.totalCompleted.breakdown.completedStatus.customers })}
                        className="flex items-center justify-between px-3 py-1.5 rounded bg-gray-50 dark:bg-gray-900/50 hover:bg-gray-100 dark:hover:bg-gray-700 text-xs transition-colors"
                      >
                        <span className="text-gray-700 dark:text-gray-300 font-medium">Status: Completed</span>
                        <span className="font-semibold text-gray-900 dark:text-white">
                          {ps.totalCompleted.breakdown.completedStatus.count}{' '}
                          <span className="text-gray-500 dark:text-gray-400 font-normal">({ps.totalCompleted.breakdown.completedStatus.percentage}%)</span>
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* In Progress (New Integration: Testing / Not yet) */}
                  <button
                    type="button"
                    onClick={() => setModalData({ title: `In Progress — New Integration (${ps.inProgress.count})`, customers: ps.inProgress.customers })}
                    className="w-full p-3.5 rounded-lg border border-gray-200 dark:border-gray-700 hover:border-blue-400 dark:hover:border-blue-700 transition-colors text-left"
                  >
                    <div className="flex items-center justify-between text-sm mb-2">
                      <div className="flex items-center gap-2">
                        <span className="w-3 h-3 rounded-full bg-blue-500" />
                        <span className="font-semibold text-gray-900 dark:text-white">In Progress (Testing / Not yet)</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-bold text-gray-900 dark:text-white">{ps.inProgress.count}</span>
                        <span className="text-xs font-semibold text-blue-600 dark:text-blue-400 w-12 text-right">{ps.inProgress.percentage}%</span>
                      </div>
                    </div>
                    <div className="w-full h-2 bg-gray-100 dark:bg-gray-700 rounded-full overflow-hidden">
                      <div className="h-full bg-blue-500 rounded-full" style={{ width: `${ps.inProgress.percentage}%` }} />
                    </div>
                  </button>

                  {/* Pending (Delayed Projects) */}
                  <button
                    type="button"
                    onClick={() => setModalData({ title: `Pending — Delayed Projects (${ps.pendingDelay.count})`, customers: ps.pendingDelay.customers })}
                    className="w-full p-3.5 rounded-lg border border-gray-200 dark:border-gray-700 hover:border-orange-400 dark:hover:border-orange-700 transition-colors text-left"
                  >
                    <div className="flex items-center justify-between text-sm mb-2">
                      <div className="flex items-center gap-2">
                        <span className="w-3 h-3 rounded-full bg-orange-500" />
                        <span className="font-semibold text-gray-900 dark:text-white">Pending (Delayed Projects)</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-bold text-gray-900 dark:text-white">{ps.pendingDelay.count}</span>
                        <span className="text-xs font-semibold text-orange-600 dark:text-orange-400 w-12 text-right">{ps.pendingDelay.percentage}%</span>
                      </div>
                    </div>
                    <div className="w-full h-2 bg-gray-100 dark:bg-gray-700 rounded-full overflow-hidden">
                      <div className="h-full bg-orange-500 rounded-full" style={{ width: `${ps.pendingDelay.percentage}%` }} />
                    </div>
                  </button>

                  {/* Cancel / Lost (Lost API Leads) */}
                  <button
                    type="button"
                    onClick={() => setModalData({ title: `Cancel / Lost — Lost API Leads (${ps.cancelLost.count})`, customers: ps.cancelLost.customers })}
                    className="w-full p-3.5 rounded-lg border border-gray-200 dark:border-gray-700 hover:border-red-400 dark:hover:border-red-700 transition-colors text-left"
                  >
                    <div className="flex items-center justify-between text-sm mb-2">
                      <div className="flex items-center gap-2">
                        <span className="w-3 h-3 rounded-full bg-red-500" />
                        <span className="font-semibold text-gray-900 dark:text-white">Cancel / Lost (Lost API Leads)</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-bold text-gray-900 dark:text-white">{ps.cancelLost.count}</span>
                        <span className="text-xs font-semibold text-red-600 dark:text-red-400 w-12 text-right">{ps.cancelLost.percentage}%</span>
                      </div>
                    </div>
                    <div className="w-full h-2 bg-gray-100 dark:bg-gray-700 rounded-full overflow-hidden">
                      <div className="h-full bg-red-500 rounded-full" style={{ width: `${ps.cancelLost.percentage}%` }} />
                    </div>
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}

function StatCard({ title, total, weekly, icon: Icon, color, onClickWeekly, onClickCard, periodLabel = "this week" }: any) {
  return (
    <div
      onClick={onClickCard}
      className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-6 flex items-center transition-transform hover:-translate-y-1 duration-200 cursor-pointer"
    >
      <div className={`p-3 rounded-lg ${color} text-white mr-4 shadow-sm`}>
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
            className="font-semibold text-indigo-600 dark:text-indigo-400 cursor-pointer hover:underline"
            onClick={(e) => {
              e.stopPropagation();
              onClickWeekly?.();
            }}
          >
            +{weekly}
          </span>
          <span className="text-gray-500 ml-1">{periodLabel}</span>
        </div>
      </div>
    </div>
  );
}
