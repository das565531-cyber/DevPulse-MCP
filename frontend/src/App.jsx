import React, { useEffect, useState } from "react";

const API_BASE = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";

const DEFAULT_WELCOME = [
  {
    role: "assistant",
    text: "DevPulse MCP Control Center (v5.0 — 15 Tools) ready. Leave the GitHub token blank to explore the default demo repositories, or paste your own GitHub token in the header to audit your own repos.",
    toolsUsed: [],
  },
];

const QUICK_PROMPTS = [
  { label: "List GitHub repos", prompt: "List all my GitHub repositories" },
  { label: "Audit all open bugs", prompt: "Audit all open bugs across my GitHub repositories" },
  { label: "Recent commits", prompt: "Show the 5 most recent commits in DevPulse-MCP" },
  { label: "List open PRs", prompt: "List open pull requests in DevPulse-MCP" },
  { label: "Bug Triage Advisor", prompt: "List issues in DevPulse-MCP, inspect any open bug details and relevant source files, and explain how to fix it" },
  { label: "Local Git status", prompt: "Check local Git repository status" },
  {
    label: "Test guarded issue",
    prompt: "Create a GitHub issue in DevPulse-MCP titled 'Verify Production Guardrails' with body 'Testing Human-in-the-Loop approval gate.'",
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState("console");
  const [readOnly, setReadOnly] = useState(false);
  const [showArchModal, setShowArchModal] = useState(false);

  // Backend health & cold-start status
  const [health, setHealth] = useState({
    status: "waking",
    latencyMs: null,
    toolsCount: 15,
  });

  // Session-only BYO GitHub token (cleared automatically when tab closes)
  const [customGithubToken, setCustomGithubToken] = useState(
    () => sessionStorage.getItem("devpulse_gh_token") || ""
  );

  // Persistent local chat history
  const [messages, setMessages] = useState(() => {
    try {
      const saved = localStorage.getItem("devpulse_chat_history");
      return saved ? JSON.parse(saved) : DEFAULT_WELCOME;
    } catch {
      return DEFAULT_WELCOME;
    }
  });

  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [pendingApproval, setPendingApproval] = useState(null);

  const [telemetry, setTelemetry] = useState(null);
  const [tools, setTools] = useState([]);
  const [evals, setEvals] = useState(null);

  useEffect(() => {
    try {
      localStorage.setItem("devpulse_chat_history", JSON.stringify(messages));
    } catch {
      // Ignore storage quota errors
    }
  }, [messages]);

  const handleTokenChange = (value) => {
    setCustomGithubToken(value);
    if (value.trim()) {
      sessionStorage.setItem("devpulse_gh_token", value.trim());
    } else {
      sessionStorage.removeItem("devpulse_gh_token");
    }
  };

  const buildHeaders = () => ({
    "Content-Type": "application/json",
    ...(customGithubToken.trim()
      ? { "X-GitHub-Token": customGithubToken.trim() }
      : {}),
  });

  const pingHealth = async () => {
    const start = performance.now();
    try {
      const res = await fetch(`${API_BASE}/api/health`);
      const elapsed = Math.round(performance.now() - start);
      if (res.ok) {
        const data = await res.json();
        setHealth({
          status: "online",
          latencyMs: elapsed,
          toolsCount: data.tools_count || 15,
        });
      } else {
        setHealth((prev) => ({ ...prev, status: "degraded" }));
      }
    } catch {
      setHealth((prev) => ({ ...prev, status: "waking" }));
    }
  };

  const loadMetadata = async () => {
    try {
      const [telRes, toolsRes, evalRes] = await Promise.all([
        fetch(`${API_BASE}/api/telemetry`),
        fetch(`${API_BASE}/api/tools`),
        fetch(`${API_BASE}/api/evals`),
      ]);
      if (telRes.ok) setTelemetry(await telRes.json());
      if (toolsRes.ok) {
        const data = await toolsRes.json();
        setTools(data.tools || []);
      }
      if (evalRes.ok) setEvals(await evalRes.json());
    } catch (err) {
      console.error("Failed to fetch dashboard metadata:", err);
    }
  };

  useEffect(() => {
    pingHealth();
    const interval = setInterval(pingHealth, 30000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    loadMetadata();
  }, [activeTab]);

  const sendPrompt = async (promptText) => {
    const trimmed = (promptText || input).trim();
    if (!trimmed || loading) return;

    setMessages((prev) => [...prev, { role: "user", text: trimmed }]);
    setInput("");
    setLoading(true);
    setPendingApproval(null);

    try {
      const res = await fetch(`${API_BASE}/api/chat`, {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify({ message: trimmed, read_only: readOnly }),
      });
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.detail || "Request failed");
      }

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: data.reply,
          toolsUsed: data.tools_used || [],
        },
      ]);

      if (data.pending_approval) {
        setPendingApproval(data.pending_approval);
      }
      loadMetadata();
      pingHealth();
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: `Error: ${err.message}`,
          toolsUsed: [],
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleApprove = async () => {
    if (!pendingApproval || loading) return;
    setLoading(true);
    const currentApproval = pendingApproval;
    setPendingApproval(null);

    try {
      const res = await fetch(`${API_BASE}/api/approve`, {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify(currentApproval),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Approval failed");

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: `Approved & executed \`${currentApproval.tool}\`:\n${JSON.stringify(
            data.result,
            null,
            2
          )}`,
          toolsUsed: [currentApproval.tool],
        },
      ]);
      loadMetadata();
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", text: `Execution error: ${err.message}`, toolsUsed: [] },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleReject = () => {
    if (!pendingApproval) return;
    const rejectedTool = pendingApproval.tool;
    setPendingApproval(null);
    setMessages((prev) => [
      ...prev,
      {
        role: "assistant",
        text: `Action \`${rejectedTool}\` was rejected by the user. No changes were made.`,
        toolsUsed: [],
      },
    ]);
  };

  const exportChatMarkdown = () => {
    const md = messages
      .map(
        (m) =>
          `### ${m.role === "user" ? "Developer" : "DevPulse MCP"}\n\n${m.text}${
            m.toolsUsed && m.toolsUsed.length
              ? `\n\n*Tools used: ${m.toolsUsed.join(", ")}*`
              : ""
          }`
      )
      .join("\n\n---\n\n");

    const blob = new Blob([`# DevPulse MCP Session Report\n\n${md}\n`], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "devpulse_session_report.md";
    link.click();
    URL.revokeObjectURL(url);
  };

  const clearChat = () => {
    setMessages(DEFAULT_WELCOME);
    setPendingApproval(null);
    localStorage.removeItem("devpulse_chat_history");
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      {/* Top Header */}
      <header className="border-b border-slate-800 bg-slate-900/90 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-emerald-400">
              DevPulse MCP Control Center
            </h1>
            <p className="text-xs text-slate-400">
              Multi-User AI Developer Plane • Human-in-the-Loop Guarded
            </p>
          </div>

          {/* Live Backend Health & Cold-Start Pulse */}
          <button
            type="button"
            onClick={pingHealth}
            title="Click to re-check backend health and latency"
            className={`px-2.5 py-1 rounded-full text-[11px] font-medium border flex items-center gap-1.5 ${
              health.status === "online"
                ? "bg-emerald-950/70 border-emerald-700/70 text-emerald-300"
                : "bg-amber-950/70 border-amber-700/70 text-amber-300 animate-pulse"
            }`}
          >
            <span>
              {health.status === "online"
                ? `🟢 Online (${health.toolsCount} Tools${
                    health.latencyMs !== null ? ` • ${health.latencyMs}ms` : ""
                  })`
                : "🟡 Waking Backend..."}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Architecture Modal Trigger */}
          <button
            type="button"
            onClick={() => setShowArchModal(true)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-500/20 border border-indigo-500/50 text-indigo-300 hover:bg-indigo-500/30 transition"
          >
            🏗️ Architecture
          </button>

          {/* Multi-User BYO GitHub Token Control */}
          <div className="flex items-center gap-2 bg-slate-800/90 border border-slate-700 rounded-lg px-3 py-1.5">
            <span className="text-xs font-medium text-slate-300 whitespace-nowrap">
              {customGithubToken.trim() ? "🟢 Custom GH Token" : "🔑 Default Demo Repo"}
            </span>
            <input
              type="password"
              value={customGithubToken}
              onChange={(e) => handleTokenChange(e.target.value)}
              placeholder="Optional ghp_... token"
              title="Stored only in browser sessionStorage. Leave empty for default demo repositories."
              className="bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none w-32"
            />
            {customGithubToken && (
              <button
                type="button"
                onClick={() => handleTokenChange("")}
                className="text-xs text-slate-400 hover:text-rose-400"
                title="Clear token and revert to default repo"
              >
                ✕
              </button>
            )}
          </div>

          {/* Read-Only Safe Mode Toggle */}
          <button
            type="button"
            onClick={() => setReadOnly((prev) => !prev)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
              readOnly
                ? "bg-amber-500/20 border-amber-500 text-amber-300"
                : "bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-500"
            }`}
          >
            {readOnly ? "🛡️ Read-Only: ON" : "⚡ Read-Only: OFF"}
          </button>
        </div>
      </header>

      {/* Navigation Tabs */}
      <nav className="border-b border-slate-800 bg-slate-900/50 px-6 flex flex-wrap gap-2">
        {[
          { id: "console", label: "AI Command Console" },
          { id: "telemetry", label: "Live Telemetry" },
          { id: "evals", label: "50-Query Eval Benchmark" },
          { id: "switchboard", label: `MCP Tools Switchboard (${tools.length || 15})` },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`px-4 py-3 text-sm font-medium border-b-2 transition ${
              activeTab === tab.id
                ? "border-emerald-400 text-emerald-400"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {/* Main Content */}
      <main className="flex-1 max-w-5xl w-full mx-auto p-6">
        {activeTab === "console" && (
          <div className="space-y-4">
            {/* Quick Prompts + Session Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-2">
                {QUICK_PROMPTS.map((qp) => (
                  <button
                    key={qp.label}
                    onClick={() => sendPrompt(qp.prompt)}
                    disabled={loading}
                    className="text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 px-3 py-1.5 rounded-full transition disabled:opacity-50"
                  >
                    {qp.label}
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={exportChatMarkdown}
                  className="text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 text-emerald-300 px-2.5 py-1.5 rounded-lg"
                >
                  ⬇️ Export .md
                </button>
                <button
                  type="button"
                  onClick={clearChat}
                  className="text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-400 hover:text-rose-300 px-2.5 py-1.5 rounded-lg"
                >
                  Clear
                </button>
              </div>
            </div>

            {/* Chat Feed */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 h-[420px] overflow-y-auto space-y-4">
              {messages.map((m, idx) => (
                <div
                  key={idx}
                  className={`flex flex-col ${
                    m.role === "user" ? "items-end" : "items-start"
                  }`}
                >
                  <div
                    className={`max-w-3xl rounded-xl px-4 py-3 text-sm whitespace-pre-wrap ${
                      m.role === "user"
                        ? "bg-emerald-600 text-white"
                        : "bg-slate-800 text-slate-100 border border-slate-700"
                    }`}
                  >
                    {m.text}
                  </div>
                  {m.toolsUsed && m.toolsUsed.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {m.toolsUsed.map((t, i) => (
                        <span
                          key={i}
                          className="text-[11px] bg-emerald-950 text-emerald-300 border border-emerald-800 px-2 py-0.5 rounded"
                        >
                          Tool used: {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              {loading && (
                <div className="text-xs text-emerald-400 animate-pulse">
                  Executing MCP pipeline...
                </div>
              )}
            </div>

            {/* Human-in-the-Loop Approval Card */}
            {pendingApproval && (
              <div className="bg-amber-950/40 border border-amber-500/60 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-amber-300">
                    ⚠️ Human-in-the-Loop Approval Required: `{pendingApproval.tool}`
                  </span>
                </div>
                <pre className="text-xs bg-slate-950 p-3 rounded border border-slate-800 overflow-x-auto text-slate-200">
                  {JSON.stringify(pendingApproval.args, null, 2)}
                </pre>
                <div className="flex gap-3">
                  <button
                    onClick={handleApprove}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold px-4 py-2 rounded-lg"
                  >
                    Approve & Execute
                  </button>
                  <button
                    onClick={handleReject}
                    className="bg-rose-600/80 hover:bg-rose-500 text-white text-xs font-semibold px-4 py-2 rounded-lg"
                  >
                    Reject
                  </button>
                </div>
              </div>
            )}

            {/* Prompt Input */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendPrompt();
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask DevPulse MCP to audit bugs, inspect PRs/commits, or diagnose code..."
                className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-sm text-slate-100 focus:outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={loading}
                className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold px-6 py-3 rounded-xl text-sm"
              >
                Send
              </button>
            </form>
          </div>
        )}

        {activeTab === "telemetry" && (
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-emerald-400">
                  Live MCP Execution Telemetry
                </h2>
                {telemetry?.storage_backend && (
                  <p className="text-xs text-slate-400">
                    Storage Driver: {telemetry.storage_backend}
                  </p>
                )}
              </div>
              <a
                href={`${API_BASE}/api/telemetry/export`}
                target="_blank"
                rel="noreferrer"
                className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold px-4 py-2 rounded-lg"
              >
                ⬇️ Download Telemetry CSV
              </a>
            </div>
            {!telemetry ? (
              <p className="text-sm text-slate-400">Loading telemetry...</p>
            ) : (
              <pre className="text-xs bg-slate-950 p-4 rounded-lg border border-slate-800 overflow-x-auto text-slate-200">
                {JSON.stringify(telemetry, null, 2)}
              </pre>
            )}
          </div>
        )}

        {activeTab === "evals" && (
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
            <h2 className="text-lg font-semibold text-emerald-400">
              50-Query Automated Eval Benchmark
            </h2>
            {!evals ? (
              <p className="text-sm text-slate-400">Loading eval results...</p>
            ) : (
              <pre className="text-xs bg-slate-950 p-4 rounded-lg border border-slate-800 overflow-x-auto text-slate-200">
                {JSON.stringify(evals, null, 2)}
              </pre>
            )}
          </div>
        )}

        {activeTab === "switchboard" && (
          <div className="grid md:grid-cols-2 gap-4">
            {tools.map((t) => (
              <div
                key={t.name}
                className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-sm font-semibold text-emerald-400">
                    {t.name}
                  </span>
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded font-semibold ${
                      t.access === "write"
                        ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                        : "bg-sky-500/20 text-sky-300 border border-sky-500/40"
                    }`}
                  >
                    {t.access.toUpperCase()}
                  </span>
                </div>
                <p className="text-xs text-slate-300">{t.description}</p>
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Interactive Architecture & Security Modal */}
      {showArchModal && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-lg font-bold text-emerald-400">
                DevPulse MCP — System Architecture & Security Model
              </h3>
              <button
                onClick={() => setShowArchModal(false)}
                className="text-slate-400 hover:text-white text-sm"
              >
                ✕ Close
              </button>
            </div>

            <div className="space-y-3 text-xs text-slate-300 leading-relaxed">
              <div className="bg-slate-950 p-3 rounded-lg border border-slate-800">
                <p className="font-semibold text-sky-300 mb-1">
                  1. Multi-User Client Layer (React + Vercel)
                </p>
                <p>
                  Optional BYO GitHub token stored strictly in browser{" "}
                  <code>sessionStorage</code> (never persisted on backend) and sent per
                  request via <code>X-GitHub-Token</code>.
                </p>
              </div>

              <div className="bg-slate-950 p-3 rounded-lg border border-slate-800">
                <p className="font-semibold text-amber-300 mb-1">
                  2. Control Plane & Safety Guardrails (FastAPI + Gemini 2.5 Flash)
                </p>
                <p>
                  <code>ContextVar</code> isolates async user tokens; Read-Only Safe Mode
                  strips mutating schemas; Human-in-the-Loop approval gate intercepts all
                  3 write tools (<code>github_create_issue</code>,{" "}
                  <code>github_comment_pr</code>, <code>notes_write_file</code>).
                </p>
              </div>

              <div className="bg-slate-950 p-3 rounded-lg border border-slate-800">
                <p className="font-semibold text-emerald-300 mb-1">
                  3. 15-Tool MCP Server & Sandboxed Execution
                </p>
                <p>
                  Async GitHub REST client with 60s token-partitioned TTL cache,{" "}
                  <code>asyncio.Semaphore(5)</code> concurrent repo auditing, and{" "}
                  <code>Path.resolve()</code> sandboxes blocking <code>.env</code>,{" "}
                  <code>.git</code>, and directory traversal.
                </p>
              </div>

              <div className="bg-slate-950 p-3 rounded-lg border border-slate-800">
                <p className="font-semibold text-purple-300 mb-1">
                  4. Dual-Driver Telemetry & Automated CI
                </p>
                <p>
                  <code>@track_tool</code> decorator logs latency and status to cloud
                  PostgreSQL (<code>DATABASE_URL</code>) with SQLite local fallback,
                  verified on every push by <code>pytest</code> + GitHub Actions CI.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}