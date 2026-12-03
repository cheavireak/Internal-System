import { useState, useEffect, useRef, useCallback } from "react";
import { Bot, Send, Download, Check, X, RefreshCw, Trash2, Copy, AlertTriangle, Terminal, User } from "lucide-react";
import * as xlsx from "xlsx";
import { useToast } from "../contexts/ToastContext";

interface TableResult {
  title: string;
  columns: string[];
  rows: Record<string, any>[];
}

interface PendingAction {
  id: string;
  type: "create_customer" | "update_customer" | "soft_delete" | "create_internal_report" | "create_kpi";
  title: string;
  summary: string;
  details: Record<string, any>;
  diff?: Array<{ field: string; before: any; after: any }>;
  records?: Array<{ id: number; label: string }>;
  status?: "pending" | "confirmed" | "cancelled";
  resultMessage?: string;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  tables?: TableResult[];
  pendingActions?: PendingAction[];
  isError?: boolean;
}

const QUICK_PROMPTS = [
  "Show YTD summary and Go Silent count",
  "List New Integration customers overdue for follow-up",
  "Show all Go Silent customers across stages",
  "Summarize SMS traffic by route"
];

export default function LocalAI() {
  const { showToast } = useToast();
  const [connected, setConnected] = useState<boolean>(false);
  const [statusError, setStatusError] = useState<string>("");
  const [models, setModels] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>("qwen2.5:7b");
  const [checkingStatus, setCheckingStatus] = useState<boolean>(true);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState<string>("");
  const [isSending, setIsSending] = useState<boolean>(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const checkStatus = useCallback(async () => {
    setCheckingStatus(true);
    try {
      const res = await fetch("/api/ai/status", {
        headers: { Authorization: `Bearer ${localStorage.getItem("token")}` }
      });
      const data = await res.json();
      setConnected(Boolean(data.connected));
      setStatusError(data.error || "");
      const list = Array.isArray(data.models) ? data.models : [];
      setModels(list);
      if (data.defaultModel) {
        setSelectedModel((prev) => (list.includes(prev) ? prev : data.defaultModel));
      }
    } catch {
      setConnected(false);
      setStatusError("Could not verify local Ollama status.");
    } finally {
      setCheckingStatus(false);
    }
  }, []);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isSending]);

  const handleCopyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      showToast(`Copied: ${cmd}`, "success");
    } catch {
      showToast("Copy failed", "error");
    }
  };

  const handleExportTable = (table: TableResult) => {
    const ws = xlsx.utils.json_to_sheet(table.rows);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, "AI Data");
    const safeName = table.title.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40) || "Local_AI_Export";
    xlsx.writeFile(wb, `${safeName}.xlsx`);
  };

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || isSending) return;

    const userMsg: ChatMessage = {
      id: `${Date.now()}-u`,
      role: "user",
      content: text
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    if (!textOverride) setInput("");
    setIsSending(true);

    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${localStorage.getItem("token")}`
        },
        body: JSON.stringify({
          model: selectedModel,
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content }))
        })
      });

      const data = await res.json();
      if (!res.ok) {
        setMessages((prev) => [
          ...prev,
          {
            id: `${Date.now()}-err`,
            role: "assistant",
            content: data.error || "Local AI failed to process the request.",
            isError: true
          }
        ]);
      } else {
        const assistantMsg: ChatMessage = {
          id: `${Date.now()}-a`,
          role: "assistant",
          content: data.reply || "",
          tables: Array.isArray(data.tables) ? data.tables : [],
          pendingActions: Array.isArray(data.pendingActions)
            ? data.pendingActions.map((a: PendingAction) => ({ ...a, status: "pending" }))
            : []
        };
        setMessages((prev) => [...prev, assistantMsg]);
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-err`,
          role: "assistant",
          content: "Network error reaching backend /api/ai/chat.",
          isError: true
        }
      ]);
    } finally {
      setIsSending(false);
    }
  };

  const handleActionDecision = async (messageId: string, actionId: string, decision: "confirm" | "cancel") => {
    setBusyActionId(actionId);
    try {
      const res = await fetch(`/api/ai/${decision}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${localStorage.getItem("token")}`
        },
        body: JSON.stringify({ actionId })
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || `Failed to ${decision} action`, "error");
        return;
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id !== messageId
            ? m
            : {
                ...m,
                pendingActions: (m.pendingActions || []).map((a) =>
                  a.id !== actionId
                    ? a
                    : {
                        ...a,
                        status: decision === "confirm" ? "confirmed" : "cancelled",
                        resultMessage: data.message || (decision === "confirm" ? "Applied successfully." : "Cancelled.")
                      }
                )
              }
        )
      );
      if (decision === "confirm") {
        showToast(data.message || "Change saved to PostgreSQL", "success");
      }
    } catch {
      showToast("Request failed", "error");
    } finally {
      setBusyActionId(null);
    }
  };

  return (
    <div className="max-w-6xl mx-auto flex flex-col h-[calc(100vh-4rem)]">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white tracking-tight">Local AI Assistant</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Offline PostgreSQL query, analysis, and confirmed edits via local Ollama.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-xs font-medium">
            <span className={`w-2 h-2 rounded-full ${connected ? "bg-green-500" : "bg-orange-500"}`} />
            <span className="text-gray-700 dark:text-gray-300">
              {checkingStatus ? "Checking Ollama..." : connected ? "Ollama Connected (Local)" : "Ollama Not Running"}
            </span>
          </div>

          {models.length > 0 && (
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-xs font-medium text-gray-700 dark:text-gray-200"
            >
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={checkStatus}
            disabled={checkingStatus}
            className="px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? "animate-spin" : ""}`} />
            Refresh
          </button>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => setMessages([])}
              className="px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-xs font-medium text-gray-600 dark:text-gray-300 hover:text-red-600 dark:hover:text-red-400 flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Offline Setup Guide if Ollama or Model Missing */}
      {(!connected || models.length === 0) && !checkingStatus && (
        <div className="mb-4 p-5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
          <div className="flex items-start gap-3">
            <Terminal className="w-5 h-5 text-indigo-600 dark:text-indigo-400 mt-0.5 shrink-0" />
            <div className="flex-1 text-sm">
              <h2 className="font-semibold text-gray-900 dark:text-white">
                {!connected ? "Complete Local Ollama Setup" : "Download a Local Model"}
              </h2>
              <p className="text-gray-600 dark:text-gray-400 mt-1">
                {statusError || "Run the commands below in your Windows terminal once installation finishes, then click Refresh."}
              </p>

              <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-3 rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-medium text-gray-500 dark:text-gray-400">Recommended (8+ GB RAM / GPU)</div>
                    <code className="text-xs font-mono text-gray-900 dark:text-gray-100">ollama pull qwen2.5:7b</code>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopyCommand("ollama pull qwen2.5:7b")}
                    className="p-1.5 text-gray-500 hover:text-indigo-600 dark:hover:text-indigo-400"
                    title="Copy command"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                </div>

                <div className="p-3 rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-medium text-gray-500 dark:text-gray-400">Lighter / CPU-Only PCs</div>
                    <code className="text-xs font-mono text-gray-900 dark:text-gray-100">ollama pull qwen2.5:3b</code>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopyCommand("ollama pull qwen2.5:3b")}
                    className="p-1.5 text-gray-500 hover:text-indigo-600 dark:hover:text-indigo-400"
                    title="Copy command"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Chat Surface */}
      <div className="flex-1 min-h-0 flex flex-col bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm overflow-hidden">
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center max-w-2xl mx-auto py-8">
              <div className="w-12 h-12 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mb-4">
                <Bot className="w-6 h-6" />
              </div>
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Ask about customers, YTD, reports, or SMS</h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1 mb-6">
                Reads exact PostgreSQL data locally. Creates, updates, stage moves, and small soft-deletes always require your confirmation.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full">
                {QUICK_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => sendMessage(prompt)}
                    className="p-3 rounded-lg border border-gray-200 dark:border-gray-700 text-left text-xs font-medium text-gray-700 dark:text-gray-300 hover:border-indigo-400 dark:hover:border-indigo-500 hover:bg-gray-50 dark:hover:bg-gray-700/40 transition-colors"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div key={msg.id} className={`flex gap-3 ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                {msg.role === "assistant" && (
                  <div className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0 mt-0.5">
                    <Bot className="w-4 h-4" />
                  </div>
                )}

                <div className={`max-w-[85%] space-y-3 ${msg.role === "user" ? "items-end flex flex-col" : "flex-1"}`}>
                  {msg.content && (
                    <div
                      className={`px-4 py-3 rounded-xl text-sm whitespace-pre-wrap leading-relaxed ${
                        msg.role === "user"
                          ? "bg-indigo-600 text-white"
                          : msg.isError
                            ? "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800"
                            : "bg-gray-50 dark:bg-gray-900/60 text-gray-800 dark:text-gray-200 border border-gray-200 dark:border-gray-700"
                      }`}
                    >
                      {msg.content}
                    </div>
                  )}

                  {/* Data Preview Tables */}
                  {msg.tables &&
                    msg.tables.map((tbl, idx) => (
                      <div
                        key={idx}
                        className="w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900/40 overflow-hidden"
                      >
                        <div className="px-4 py-2.5 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between gap-3 bg-gray-50 dark:bg-gray-900/60">
                          <span className="text-xs font-semibold text-gray-800 dark:text-gray-200">{tbl.title}</span>
                          {tbl.rows.length > 0 && (
                            <button
                              type="button"
                              onClick={() => handleExportTable(tbl)}
                              className="px-2.5 py-1 rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center gap-1.5"
                            >
                              <Download className="w-3.5 h-3.5" />
                              Export Excel
                            </button>
                          )}
                        </div>

                        {tbl.rows.length === 0 ? (
                          <div className="px-4 py-6 text-center text-xs text-gray-500 dark:text-gray-400">
                            No matching records found.
                          </div>
                        ) : (
                          <div className="overflow-x-auto max-h-72">
                            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700 text-xs">
                              <thead className="bg-gray-50 dark:bg-gray-900/80 sticky top-0">
                                <tr>
                                  {tbl.columns.map((col) => (
                                    <th
                                      key={col}
                                      className="px-3 py-2 text-left font-semibold text-gray-500 dark:text-gray-400 uppercase whitespace-nowrap"
                                    >
                                      {col}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                                {tbl.rows.map((row, rIdx) => (
                                  <tr key={rIdx} className="hover:bg-gray-50 dark:hover:bg-gray-800/60">
                                    {tbl.columns.map((col) => (
                                      <td
                                        key={col}
                                        className="px-3 py-2 text-gray-800 dark:text-gray-200 whitespace-nowrap tabular-nums max-w-[260px] truncate"
                                      >
                                        {typeof row[col] === "boolean"
                                          ? row[col]
                                            ? "Yes"
                                            : "No"
                                          : String(row[col] ?? "-")}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    ))}

                  {/* Confirmation Cards for Writes / Soft Deletes */}
                  {msg.pendingActions &&
                    msg.pendingActions.map((act) => (
                      <div
                        key={act.id}
                        className="w-full p-4 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-900/10 space-y-3"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2 text-sm font-semibold text-gray-900 dark:text-white">
                              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                              {act.title}
                            </div>
                            <p className="text-xs text-gray-600 dark:text-gray-400 mt-0.5">{act.summary}</p>
                          </div>
                        </div>

                        {act.diff && act.diff.length > 0 && (
                          <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900/60 divide-y divide-gray-100 dark:divide-gray-800 text-xs">
                            {act.diff.map((d) => (
                              <div key={d.field} className="px-3 py-2 flex items-center justify-between gap-4">
                                <span className="font-medium text-gray-600 dark:text-gray-400">{d.field}</span>
                                <div className="flex items-center gap-2 tabular-nums">
                                  <span className="text-gray-400 line-through">{String(d.before ?? "-")}</span>
                                  <span className="text-gray-400">→</span>
                                  <span className="font-semibold text-gray-900 dark:text-white">{String(d.after ?? "-")}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {act.records && act.records.length > 0 && (
                          <div className="rounded-lg border border-red-200 dark:border-red-900/50 bg-white dark:bg-gray-900/60 divide-y divide-gray-100 dark:divide-gray-800 text-xs">
                            {act.records.map((rec) => (
                              <div key={rec.id} className="px-3 py-2 flex items-center justify-between">
                                <span className="font-medium text-gray-900 dark:text-white">{rec.label}</span>
                                <span className="text-gray-500 dark:text-gray-400 tabular-nums">ID #{rec.id}</span>
                              </div>
                            ))}
                          </div>
                        )}

                        {act.type !== "update_customer" && act.type !== "soft_delete" && (
                          <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900/60 p-3 grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                            {Object.entries(act.details || {})
                              .filter(([, v]) => v !== "" && v !== null && v !== undefined)
                              .map(([k, v]) => (
                                <div key={k}>
                                  <div className="text-gray-400">{k}</div>
                                  <div className="font-medium text-gray-900 dark:text-white truncate">{String(v)}</div>
                                </div>
                              ))}
                          </div>
                        )}

                        {act.status === "pending" ? (
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              disabled={busyActionId === act.id}
                              onClick={() => handleActionDecision(msg.id, act.id, "confirm")}
                              className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium flex items-center gap-1.5 disabled:opacity-60"
                            >
                              <Check className="w-3.5 h-3.5" />
                              {busyActionId === act.id ? "Applying..." : "Confirm"}
                            </button>
                            <button
                              type="button"
                              disabled={busyActionId === act.id}
                              onClick={() => handleActionDecision(msg.id, act.id, "cancel")}
                              className="px-4 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 text-xs font-medium flex items-center gap-1.5 disabled:opacity-60"
                            >
                              <X className="w-3.5 h-3.5" />
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div
                            className={`text-xs font-medium ${
                              act.status === "confirmed"
                                ? "text-green-700 dark:text-green-400"
                                : "text-gray-500 dark:text-gray-400"
                            }`}
                          >
                            {act.resultMessage}
                          </div>
                        )}
                      </div>
                    ))}
                </div>

                {msg.role === "user" && (
                  <div className="w-8 h-8 rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 flex items-center justify-center shrink-0 mt-0.5">
                    <User className="w-4 h-4" />
                  </div>
                )}
              </div>
            ))
          )}

          {isSending && (
            <div className="flex items-center gap-3 text-xs text-gray-500 dark:text-gray-400">
              <div className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                <Bot className="w-4 h-4" />
              </div>
              <span>Thinking locally with {selectedModel}...</span>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Input Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage();
          }}
          className="p-4 border-t border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-900/50 flex items-center gap-3"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask for customer data, YTD totals, SMS summary, or request a confirmed update..."
            disabled={isSending}
            className="flex-1 px-4 py-2.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <button
            type="submit"
            disabled={isSending || !input.trim()}
            className="px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            <Send className="w-4 h-4" />
            Send
          </button>
        </form>
      </div>
    </div>
  );
}
