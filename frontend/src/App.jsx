import React, { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";

const API_BASE = (import.meta.env.VITE_API_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");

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
  { label: "Bug Triage Advisor", prompt: "List issues in DevPulse-MCP, inspect any open bug details and relevant source files, and suggest a fix" },
  { label: "Local Git status", prompt: "Check local Git repository status" },
  { label: "Test guarded issue", prompt: "Create a GitHub issue in DevPulse-MCP titled 'Verify HITL write gate' with body 'Testing approval workflow' and label 'enhancement'" },
];

function MarkdownMessage({ content }) {
  return (
    <div className="prose prose-invert max-w-none text-sm leading-relaxed text-zinc-200">
      <ReactMarkdown
        components={{
          p: ({ children }) => <p className="mb-2.5 last:mb-0">{children}</p>,
          ul: ({ children }) => (
            <ul className="mb-2.5 list-disc space-y-1 pl-5 text-zinc-200">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="mb-2.5 list-decimal space-y-1 pl-5 text-zinc-200">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          h1: ({ children }) => (
            <h1 className="mb-2 mt-3 text-base font-semibold text-white">{children}</h1>
          ),
          h2: ({ children }) => (
            <h2 className="mb-1.5 mt-3 text-sm font-semibold text-white">{children}</h2>
          ),
          h3: ({ children }) => (
            <h3 className="mb-1 mt-2.5 text-sm font-medium text-zinc-100">{children}</h3>
          ),
          strong: ({ children }) => (
            <strong className="font-semibold text-white">{children}</strong>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="text-emerald-400 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-300"
            >
              {children}
            </a>
          ),
          code: ({ inline, className, children, ...props }) => {
            const isInline = inline ?? !String(children).includes("\n");
            if (isInline) {
              return (
                <code
                  className="rounded border border-zinc-700/80 bg-zinc-900 px-1.5 py-0.5 font-mono text-xs text-emerald-300"
                  {...props}
                >
                  {children}
                </code>
              );
            }
            return (
              <pre className="my-2.5 overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-200">
                <code className={className} {...props}>
                  {children}
                </code>
              </pre>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState("console");
  const [messages, setMessages] = useState(() => {
    try {
      const saved = localStorage.getItem("devpulse_chat_v5");
      return saved ? JSON.parse(saved) : DEFAULT_WELCOME;
    } catch {
      return DEFAULT_WELCOME;
    }
  });
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [pendingApproval, setPendingApproval] = useState(null);
  const [readOnly, setReadOnly] = useState(false);
  const [githubToken, setGithubToken] = useState(() => sessionStorage.getItem("devpulse_gh_token") || "");
  const [showArchModal, setShowArchModal] = useState(false);

  const [backendStatus, setBackendStatus] = useState({
    online: false,
    toolsCount: 15,
    latencyMs: null,
  });

  const [telemetry, setTelemetry] = useState({ driver: "SQLite", records: [], summary: [] });
  const [evalReport, setEvalReport] = useState(null);
  const [toolsList, setToolsList] = useState([]);

  useEffect(() => {
    try {
      localStorage.setItem("devpulse_chat_v5", JSON.stringify(messages));
    } catch {
      // Ignore storage quota issues
    }
  }, [messages]);

  const buildHeaders = () => {
    const headers = { "Content-Type": "application/json" };
    if (githubToken.trim()) {
      headers["X-GitHub-Token"] = githubToken.trim();
    }
    return headers;
  };

  const handleTokenChange = (val) => {
    setGithubToken(val);
    if (val.trim()) {
      sessionStorage.setItem("devpulse_gh_token", val.trim());
    } else {
      sessionStorage.removeItem("devpulse_gh_token");
    }
  };

  const checkHealth = async () => {
    const start = performance.now();
    try {
      const res = await fetch(`${API_BASE}/api/health`);
      if (!res.ok) throw new Error("Unhealthy");
      const data = await res.json();
      setBackendStatus({
        online: true,
        toolsCount: data.tools_count || 15,
        latencyMs: Math.round(performance.now() - start),
      });
    } catch {
      setBackendStatus((prev) => ({ ...prev, online: false, latencyMs: null }));
    }
  };

  const fetchTelemetry = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/telemetry`, { headers: buildHeaders() });
      if (res.ok) setTelemetry(await res.json());
    } catch {
      // Ignore transient network errors
    }
  };

  const fetchEvals = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/evals`, { headers: buildHeaders() });
      if (res.ok) setEvalReport(await res.json());
    } catch {
      // Ignore transient network errors
    }
  };

  const fetchTools = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/tools`, { headers: buildHeaders() });
      if (res.ok) {
        const data = await res.json();
        setToolsList(data.tools || []);
      }
    } catch {
      // Ignore transient network errors
    }
  };

  useEffect(() => {
    checkHealth();
    fetchTools();
    const interval = setInterval(checkHealth, 30000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (activeTab === "telemetry") fetchTelemetry();
    if (activeTab === "evals") fetchEvals();
    if (activeTab === "tools") fetchTools();
  }, [activeTab]);

  const sendMessage = async (promptText) => {
    const query = (promptText ?? input).trim();
    if (!query || loading) return;

    const updatedHistory = [...messages, { role: "user", text: query }];
    setMessages(updatedHistory);
    if (!promptText) setInput("");
    setLoading(true);
    setPendingApproval(null);

    try {
      const res = await fetch(`${API_BASE}/api/chat`, {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify({
          message: query,
          history: updatedHistory.slice(-10).map((m) => ({ role: m.role, text: m.text })),
          read_only: readOnly,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Request failed");
      }

      if (data.pending_approval) {
        setPendingApproval(data.pending_approval);
      }

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: data.reply || "Completed.",
          toolsUsed: data.tools_used || [],
        },
      ]);
      fetchTelemetry();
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

  const handleApproval = async (approved) => {
    if (!pendingApproval) return;
    const action = pendingApproval;
    setPendingApproval(null);

    if (!approved) {
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: `Action \`${action.tool}\` was rejected by operator. No external state was modified.`,
          toolsUsed: [],
        },
      ]);
      return;
    }

    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/approve`, {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify({
          tool: action.tool,
          args: action.args,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Approval execution failed");

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text: `Approved & executed \`${action.tool}\`:\n\n\`\`\`json\n${JSON.stringify(data.result, null, 2)}\n\`\`\``,
          toolsUsed: [action.tool],
        },
      ]);
      fetchTelemetry();
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", text: `Approval Error: ${err.message}`, toolsUsed: [] },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const exportMarkdownReport = () => {
    const mdLines = [
      "# DevPulse MCP — Engineering Session Report",
      `Generated: ${new Date().toISOString()}`,
      "",
      ...messages.map((m) => {
        const heading = m.role === "user" ? "## Operator Prompt" : "## DevPulse MCP Response";
        const toolsLine =
          m.toolsUsed && m.toolsUsed.length > 0
            ? `*Tools Invoked:* \`${m.toolsUsed.join("`, `")}\`\n\n`
            : "";
        return `${heading}\n\n${toolsLine}${m.text}\n`;
      }),
    ];
    const blob = new Blob([mdLines.join("\n---\n\n")], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `devpulse-session-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* Developer Console Header */}
      <header className="border-b border-zinc-800 bg-zinc-950/95 px-5 py-3.5 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 font-mono text-sm font-bold text-emerald-400">
              &gt;_
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-base font-semibold tracking-tight text-zinc-100">
                  DevPulse MCP
                </h1>
                <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[11px] text-zinc-400">
                  v5.0
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] ${
                    backendStatus.online
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                      : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      backendStatus.online ? "bg-emerald-400" : "animate-pulse bg-amber-400"
                    }`}
                  />
                  {backendStatus.online
                    ? `ONLINE · ${backendStatus.toolsCount} TOOLS (${backendStatus.latencyMs}ms)`
                    : "WAKING RENDER INSTANCE..."}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-zinc-400">
                Repository Audit, Code Triage &amp; Guarded MCP Execution Plane
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowArchModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-800"
            >
              <svg
                className="h-3.5 w-3.5 text-zinc-400"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="8.5" y="14" width="7" height="7" rx="1" />
                <path d="M6.5 10v2h11v-2M12 12v2" />
              </svg>
              System Blueprint
            </button>

            <div className="flex items-center overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900">
              <span className="border-r border-zinc-800 px-2.5 py-1.5 font-mono text-[11px] text-zinc-400">
                {githubToken ? "CUSTOM PAT" : "DEMO SCOPE"}
              </span>
              <input
                type="password"
                value={githubToken}
                onChange={(e) => handleTokenChange(e.target.value)}
                placeholder="ghp_... (session only)"
                aria-label="GitHub Personal Access Token"
                className="w-44 bg-transparent px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none"
              />
              {githubToken && (
                <button
                  type="button"
                  onClick={() => handleTokenChange("")}
                  title="Clear session token"
                  className="px-2 text-xs text-zinc-400 hover:text-zinc-200"
                >
                  ×
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setReadOnly((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-medium transition ${
                readOnly
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                  : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  readOnly ? "bg-amber-400" : "bg-zinc-500"
                }`}
              />
              {readOnly ? "READ-ONLY: ON" : "WRITE GUARD: HITL"}
            </button>
          </div>
        </div>
      </header>

      {/* Navigation Tabs */}
      <nav className="border-b border-zinc-800 bg-zinc-900/40 px-5">
        <div className="mx-auto flex max-w-7xl gap-6 overflow-x-auto">
          {[
            { id: "console", label: "AI Command Console" },
            { id: "telemetry", label: "Live Telemetry" },
            { id: "evals", label: "50-Query Eval Benchmark" },
            { id: "tools", label: `MCP Tools Switchboard (${toolsList.length || 15})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`border-b-2 py-3 text-xs font-medium whitespace-nowrap transition ${
                activeTab === tab.id
                  ? "border-emerald-400 text-emerald-300"
                  : "border-transparent text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </nav>

      {/* Main Content Area */}
      <main className="mx-auto max-w-7xl px-5 py-5">
        {activeTab === "console" && (
          <div className="space-y-4">
            {/* Quick Prompts & Session Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {QUICK_PROMPTS.map((qp) => (
                  <button
                    key={qp.label}
                    type="button"
                    disabled={loading}
                    onClick={() => sendMessage(qp.prompt)}
                    className="rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 transition hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-50"
                  >
                    {qp.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={exportMarkdownReport}
                  className="rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-white"
                >
                  Export .md
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMessages(DEFAULT_WELCOME);
                    setPendingApproval(null);
                  }}
                  className="rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                >
                  Clear
                </button>
              </div>
            </div>

            {/* Chat Feed */}
            <div className="h-[460px] space-y-3 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
              {messages.map((msg, idx) => (
                <div
                  key={idx}
                  className={`flex flex-col ${
                    msg.role === "user" ? "items-end" : "items-start"
                  }`}
                >
                  <div
                    className={`max-w-3xl rounded-xl px-4 py-3 ${
                      msg.role === "user"
                        ? "bg-emerald-600 text-white"
                        : "border border-zinc-800 bg-zinc-900 text-zinc-100"
                    }`}
                  >
                    {msg.toolsUsed && msg.toolsUsed.length > 0 && (
                      <div className="mb-2 flex flex-wrap gap-1.5">
                        {msg.toolsUsed.map((tool, i) => (
                          <span
                            key={i}
                            className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] text-emerald-300"
                          >
                            tool:{tool}
                          </span>
                        ))}
                      </div>
                    )}

                    {msg.role === "assistant" ? (
                      <MarkdownMessage content={msg.text} />
                    ) : (
                      <p className="whitespace-pre-wrap text-sm">{msg.text}</p>
                    )}
                  </div>
                </div>
              ))}

              {loading && (
                <div className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 px-3.5 py-2 font-mono text-xs text-zinc-400">
                  <span className="h-2 w-2 animate-ping rounded-full bg-emerald-400" />
                  Executing MCP tool pipeline...
                </div>
              )}
            </div>

            {/* Human-in-the-Loop Approval Card */}
            {pendingApproval && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
                      Human-in-the-Loop Write Gate
                    </span>
                    <p className="mt-0.5 text-sm text-zinc-200">
                      Gemini requested write execution for{" "}
                      <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-xs text-amber-300">
                        {pendingApproval.tool}
                      </code>
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleApproval(true)}
                      className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                    >
                      Approve &amp; Execute
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApproval(false)}
                      className="rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                    >
                      Reject
                    </button>
                  </div>
                </div>
                <pre className="mt-3 overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-300">
                  {JSON.stringify(pendingApproval.args, null, 2)}
                </pre>
              </div>
            )}

            {/* Prompt Input Bar */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendMessage();
              }}
              className="flex gap-2.5"
            >
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask DevPulse MCP to audit bugs, inspect PRs/commits, or diagnose code..."
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 focus:border-emerald-500/50 focus:outline-none"
              />
              <button
                type="submit"
                disabled={loading || !input.trim()}
                className="rounded-xl bg-emerald-600 px-5 py-3 text-sm font-medium text-white transition hover:bg-emerald-500 disabled:opacity-50"
              >
                Send
              </button>
            </form>
          </div>
        )}

        {activeTab === "telemetry" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-white">Tool Execution Telemetry</h2>
                <p className="text-xs text-zinc-400">
                  Active persistence driver:{" "}
                  <span className="font-mono text-emerald-400">{telemetry.driver}</span>
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={fetchTelemetry}
                  className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
                >
                  Refresh
                </button>
                <a
                  href={`${API_BASE}/api/telemetry/export`}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                >
                  Download CSV
                </a>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900/50">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-800 bg-zinc-900 font-mono text-zinc-400">
                  <tr>
                    <th className="px-4 py-2.5">Timestamp</th>
                    <th className="px-4 py-2.5">MCP Tool</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Latency (ms)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {(telemetry.records || []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center text-zinc-500">
                        No telemetry records yet. Run a tool from the Command Console.
                      </td>
                    </tr>
                  ) : (
                    telemetry.records.map((row, i) => (
                      <tr key={i} className="hover:bg-zinc-900/80">
                        <td className="px-4 py-2 font-mono text-zinc-400">{row.timestamp}</td>
                        <td className="px-4 py-2 font-mono text-emerald-300">{row.tool_name}</td>
                        <td className="px-4 py-2">
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${
                              row.status === "SUCCESS"
                                ? "bg-emerald-500/10 text-emerald-300"
                                : "bg-rose-500/10 text-rose-300"
                            }`}
                          >
                            {row.status}
                          </span>
                        </td>
                        <td className="px-4 py-2 font-mono text-zinc-300">{row.duration_ms} ms</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === "evals" && (
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
            <h2 className="text-sm font-semibold text-white">50-Query Tool Routing Benchmark</h2>
            <p className="mt-1 text-xs text-zinc-400">
              Evaluates precision of Gemini tool selection across repository audits, PR inspection,
              sandboxes, and guarded write prompts.
            </p>
            {evalReport ? (
              <pre className="mt-4 overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs text-zinc-300">
                {JSON.stringify(evalReport, null, 2)}
              </pre>
            ) : (
              <p className="mt-4 font-mono text-xs text-zinc-500">
                Loading benchmark report from /api/evals...
              </p>
            )}
          </div>
        )}

        {activeTab === "tools" && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {toolsList.map((t) => (
              <div
                key={t.name}
                className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <code className="font-mono text-xs font-semibold text-emerald-300">
                    {t.name}
                  </code>
                  <span
                    className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      t.mode === "WRITE"
                        ? "border border-amber-500/30 bg-amber-500/10 text-amber-300"
                        : "border border-zinc-700 bg-zinc-800 text-zinc-300"
                    }`}
                  >
                    {t.mode || "READ"}
                  </span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-zinc-400">{t.description}</p>
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Architecture Blueprint Modal */}
      {showArchModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="max-w-2xl rounded-2xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <h3 className="text-sm font-semibold text-white">
                DevPulse MCP — 4-Layer Control Plane Architecture
              </h3>
              <button
                type="button"
                onClick={() => setShowArchModal(false)}
                className="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                ESC / Close
              </button>
            </div>
            <div className="mt-4 space-y-3 text-xs leading-relaxed text-zinc-300">
              <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
                <span className="font-mono font-semibold text-emerald-400">
                  1. Presentation Layer (Vercel · React + Tailwind v4)
                </span>
                <p className="mt-1 text-zinc-400">
                  Session-scoped PAT storage (sessionStorage), Read-Only safe mode toggle, and
                  interactive Human-in-the-Loop approval cards.
                </p>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
                <span className="font-mono font-semibold text-emerald-400">
                  2. Control Plane &amp; Isolation Layer (Render · FastAPI + ContextVar)
                </span>
                <p className="mt-1 text-zinc-400">
                  Binds per-request X-GitHub-Token headers via Python contextvars.ContextVar and
                  partitions 60s TTL GitHub API caches by SHA-256 token fingerprint.
                </p>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
                <span className="font-mono font-semibold text-emerald-400">
                  3. MCP Tool &amp; Sandbox Layer (FastMCP · Gemini 3.5 Flash-Lite)
                </span>
                <p className="mt-1 text-zinc-400">
                  15 tools (12 Read, 3 Guarded Write) with Path.resolve() directory-traversal
                  protection and secret isolation (.env, .git, venv).
                </p>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
                <span className="font-mono font-semibold text-emerald-400">
                  4. Dual-Driver Telemetry Layer (PostgreSQL + SQLite)
                </span>
                <p className="mt-1 text-zinc-400">
                  @track_tool decorator records execution latency (ms) and status into cloud
                  PostgreSQL (DATABASE_URL) or local SQLite (audit.db).
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}