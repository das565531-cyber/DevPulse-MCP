import React, { useEffect, useState } from "react";

const API_BASE = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";

const QUICK_PROMPTS = [
  { label: "List GitHub repos", prompt: "List all my GitHub repositories" },
  { label: "Audit all open bugs", prompt: "Audit all open bugs across my GitHub repositories" },
  { label: "Local Git status", prompt: "Check local Git repository status" },
  { label: "Search local codebase", prompt: "Search the local codebase for CORSMiddleware" },
  { label: "Read local notes", prompt: "List and read my local workspace notes" },
  { label: "Fetch live web docs", prompt: "Fetch and summarize https://modelcontextprotocol.io/introduction" },
  {
    label: "Test guarded issue",
    prompt: "Create a GitHub issue in DevPulse-MCP titled 'Verify Phase 2 Multi-User Auth' with body 'Testing Human-in-the-Loop approval gate.'",
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState("console");
  const [readOnly, setReadOnly] = useState(false);
  const [customGithubToken, setCustomGithubToken] = useState(
    () => sessionStorage.getItem("devpulse_gh_token") || ""
  );

  const [messages, setMessages] = useState([
    {
      role: "assistant",
      text: "DevPulse MCP Control Center ready. Leave the GitHub token empty to inspect the default demo repositories, or paste your own token in the header to audit your own GitHub account.",
      toolsUsed: [],
    },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [pendingApproval, setPendingApproval] = useState(null);

  const [telemetry, setTelemetry] = useState(null);
  const [tools, setTools] = useState([]);
  const [evals, setEvals] = useState(null);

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

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      {/* Top Header */}
      <header className="border-b border-slate-800 bg-slate-900/90 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-emerald-400">
            DevPulse MCP Control Center
          </h1>
          <p className="text-xs text-slate-400">
            Multi-User AI Developer Plane • Human-in-the-Loop Guarded
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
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
              className="bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none w-36"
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
            {readOnly ? "🛡️ Read-Only Safe Mode: ON" : "⚡ Read-Only Safe Mode: OFF"}
          </button>
        </div>
      </header>

      {/* Navigation Tabs */}
      <nav className="border-b border-slate-800 bg-slate-900/50 px-6 flex gap-2">
        {[
          { id: "console", label: "AI Command Console" },
          { id: "telemetry", label: "Live Telemetry" },
          { id: "evals", label: "50-Query Eval Benchmark" },
          { id: "switchboard", label: `MCP Tools Switchboard (${tools.length})` },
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
            {/* Quick Prompts */}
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
                placeholder="Ask DevPulse MCP to audit bugs, inspect code, or create a guarded issue..."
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
            <h2 className="text-lg font-semibold text-emerald-400">
              Live MCP Execution Telemetry
            </h2>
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
    </div>
  );
}