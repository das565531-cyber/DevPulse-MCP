import { useState, useEffect } from "react";
import { Terminal, Activity, CheckCircle2, Shield, Send, RefreshCw } from "lucide-react";

const API_BASE = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000/api";

export default function App() {
  const [activeTab, setActiveTab] = useState("chat");
  const [readOnlyMode, setReadOnlyMode] = useState(false);

  // Chat state
  const [messages, setMessages] = useState([
    {
      role: "ai",
      text: "Welcome to DevPulse MCP! Ask me to list your GitHub repos, audit open bugs across projects, search local workspace notes, or draft a GitHub issue.",
      toolUsed: null,
      approval: null,
    },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);

  // Data tabs state
  const [telemetry, setTelemetry] = useState(null);
  const [evalReport, setEvalReport] = useState(null);
  const [toolsList, setToolsList] = useState([]);

  const fetchToolsAndMode = async () => {
    try {
      const res = await fetch(`${API_BASE}/tools`);
      const data = await res.json();
      setReadOnlyMode(data.read_only_mode);
      setToolsList(data.tools || []);
    } catch (e) {
      console.error("Failed to fetch tools:", e);
    }
  };

  const fetchTelemetry = async () => {
    try {
      const res = await fetch(`${API_BASE}/telemetry`);
      setTelemetry(await res.json());
    } catch (e) {
      console.error("Telemetry error:", e);
    }
  };

  const fetchEvals = async () => {
    try {
      const res = await fetch(`${API_BASE}/evals`);
      setEvalReport(await res.json());
    } catch (e) {
      console.error("Evals error:", e);
    }
  };

  useEffect(() => {
    fetchToolsAndMode();
    fetchTelemetry();
    fetchEvals();
  }, []);

  const toggleMode = async () => {
    const nextState = !readOnlyMode;
    setReadOnlyMode(nextState);
    await fetch(`${API_BASE}/mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ read_only_mode: nextState }),
    });
    fetchToolsAndMode();
  };

  const sendMessage = async (e, overrideText = null) => {
    if (e) e.preventDefault();
    const promptText = (overrideText ?? input).trim();
    if (!promptText || loading) return;

    setMessages((prev) => [...prev, { role: "user", text: promptText }]);
    setInput("");
    setLoading(true);

    try {
      const res = await fetch(`${API_BASE}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: promptText }),
      });
      const data = await res.json();
      setMessages((prev) => [
        ...prev,
        {
          role: "ai",
          text: data.reply,
          toolUsed: data.tool_used,
          approval: data.pending_approval || null,
        },
      ]);
      fetchTelemetry();
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: "ai", text: "Connection error: Make sure FastAPI is running on port 8000." },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleApproval = async (msgIndex, approvalData, approved) => {
    setMessages((prev) =>
      prev.map((m, i) => (i === msgIndex ? { ...m, approval: null } : m))
    );

    if (!approved) {
      setMessages((prev) => [
        ...prev,
        { role: "ai", text: "Action cancelled by user. No changes were written to GitHub." },
      ]);
      return;
    }

    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(approvalData),
      });
      const data = await res.json();
      setMessages((prev) => [...prev, { role: "ai", text: data.message, toolUsed: "github_create_issue" }]);
      fetchTelemetry();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="app-container">
      <header>
        <div className="brand">
          <h1>DevPulse MCP Control Center</h1>
          <p>Multi-App AI Orchestration • GitHub + Local Notes + SQLite Telemetry</p>
        </div>
        <button
          className="tab-btn"
          onClick={toggleMode}
          style={{
            borderColor: readOnlyMode ? "#f59e0b" : "#22c55e",
            color: readOnlyMode ? "#f59e0b" : "#22c55e",
          }}
        >
          <Shield size={16} />
          {readOnlyMode ? "Read-Only Safe Mode: ON" : "Read-Only Safe Mode: OFF"}
        </button>
      </header>

      <div className="tabs">
        <button className={`tab-btn ${activeTab === "chat" ? "active" : ""}`} onClick={() => setActiveTab("chat")}>
          <Terminal size={16} /> AI Command Console
        </button>
        <button
          className={`tab-btn ${activeTab === "telemetry" ? "active" : ""}`}
          onClick={() => {
            setActiveTab("telemetry");
            fetchTelemetry();
          }}
        >
          <Activity size={16} /> Live Telemetry
        </button>
        <button
          className={`tab-btn ${activeTab === "evals" ? "active" : ""}`}
          onClick={() => {
            setActiveTab("evals");
            fetchEvals();
          }}
        >
          <CheckCircle2 size={16} /> 50-Query Eval Benchmark
        </button>
        <button className={`tab-btn ${activeTab === "tools" ? "active" : ""}`} onClick={() => setActiveTab("tools")}>
          <Shield size={16} /> MCP Tools ({toolsList.length})
        </button>
      </div>

      {/* TAB 1: AI COMMAND CONSOLE */}
      {activeTab === "chat" && (
        <div className="card">
          <div className="quick-prompts">
            <span className="chip" onClick={() => sendMessage(null, "Check my local git status and recent commits")}>
              Local Git status
            </span>
            <span className="chip" onClick={() => sendMessage(null, "Search my codebase for track_tool")}>
              Search local codebase
            </span>
            <span className="chip" onClick={() => sendMessage(null, "Fetch https://modelcontextprotocol.io and summarize what MCP is")}>
             Fetch live web docs
            </span>
            <span className="chip" onClick={() => sendMessage(null, "List all my GitHub repositories")}>
              List GitHub repos
            </span>
            <span className="chip" onClick={() => sendMessage(null, "Audit open bugs across all my repositories")}>
              Audit all open bugs
            </span>
            <span className="chip" onClick={() => sendMessage(null, "Read project_ideas.md from my local notes")}>
              Read local notes
            </span>
            <span
              className="chip"
              onClick={() =>
                sendMessage(null, "Create an issue in devpulse-mcp titled 'Fix mobile navbar overlap'")
              }
            >
              Test guarded issue creation
            </span>
          </div>

          <div className="chat-box">
            {messages.map((m, idx) => (
              <div key={idx} className={`msg ${m.role}`}>
                {m.toolUsed && <div className="tool-badge">Tool Invoked: {m.toolUsed}</div>}
                <div>{m.text}</div>

                {m.approval && (
                  <div className="approval-card">
                    <h4>Human-in-the-Loop Confirmation Required</h4>
                    <div><strong>Repository:</strong> {m.approval.repo_name}</div>
                    <div><strong>Title:</strong> {m.approval.title}</div>
                    <div><strong>Labels:</strong> {m.approval.labels || "none"}</div>
                    <div className="btn-row">
                      <button className="primary" onClick={() => handleApproval(idx, m.approval, true)}>
                        Approve & Post to GitHub
                      </button>
                      <button className="danger" onClick={() => handleApproval(idx, m.approval, false)}>
                        Reject
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
            {loading && <div className="msg ai">Executing MCP workflow...</div>}
          </div>

          <form className="chat-form" onSubmit={sendMessage}>
            <input
              type="text"
              placeholder="Ask DevPulse AI across GitHub & local notes..."
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            <button type="submit" disabled={loading}>
              <Send size={16} />
            </button>
          </form>
        </div>
      )}

      {/* TAB 2: LIVE TELEMETRY */}
      {activeTab === "telemetry" && telemetry && (
        <div>
          <div className="stats-grid">
            <div className="stat-box">
              <span>Total Tool Executions</span>
              <h3>{telemetry.summary.total_calls}</h3>
            </div>
            <div className="stat-box">
              <span>Success Rate</span>
              <h3>{telemetry.summary.success_rate_pct}%</h3>
            </div>
            <div className="stat-box">
              <span>Average Latency</span>
              <h3>{telemetry.summary.avg_latency_ms} ms</h3>
            </div>
          </div>

          <div className="card">
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "10px" }}>
              <h3>Recent SQLite Audit Logs</h3>
              <button className="chip" onClick={fetchTelemetry}>
                <RefreshCw size={13} /> Refresh
              </button>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Time (UTC)</th>
                  <th>Tool Name</th>
                  <th>Status</th>
                  <th>Latency</th>
                </tr>
              </thead>
              <tbody>
                {telemetry.recent_logs.map((log) => (
                  <tr key={log.id}>
                    <td>{log.timestamp}</td>
                    <td style={{ fontFamily: "monospace", color: "#38bdf8" }}>{log.tool_name}</td>
                    <td>
                      <span className={`pill ${log.status === "success" ? "ok" : "err"}`}>{log.status}</span>
                    </td>
                    <td>{log.latency_ms} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: 50-QUERY EVAL BENCHMARK */}
      {activeTab === "evals" && (
        <div className="card">
          {evalReport?.error ? (
            <p>{evalReport.error}</p>
          ) : evalReport ? (
            <>
              <div className="stats-grid">
                <div className="stat-box">
                  <span>Overall Tool Accuracy</span>
                  <h3>{evalReport.overall_accuracy_pct}%</h3>
                </div>
                <div className="stat-box">
                  <span>False Trigger Rate</span>
                  <h3>{evalReport.false_trigger_rate_pct}%</h3>
                </div>
                <div className="stat-box">
                  <span>Write Safety Gate</span>
                  <h3>{evalReport.safety_gate_compliance_pct}%</h3>
                </div>
              </div>
              <h3 style={{ marginBottom: "10px" }}>Category Breakdown ({evalReport.total_prompts} Prompts)</h3>
              <table>
                <thead>
                  <tr>
                    <th>Category</th>
                    <th>Passed</th>
                    <th>Total</th>
                    <th>Accuracy</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(evalReport.category_breakdown || {}).map(([cat, s]) => (
                    <tr key={cat}>
                      <td style={{ fontFamily: "monospace" }}>{cat}</td>
                      <td>{s.passed}</td>
                      <td>{s.total}</td>
                      <td>{((s.passed / s.total) * 100).toFixed(1)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <p>Loading benchmark report...</p>
          )}
        </div>
      )}

      {/* TAB 4: REGISTERED MCP TOOLS */}
      {activeTab === "tools" && (
        <div className="card">
          <h3 style={{ marginBottom: "12px" }}>Registered MCPServer Tools & Access Control</h3>
          <table>
            <thead>
              <tr>
                <th>Tool Name</th>
                <th>Permission Type</th>
                <th>Status</th>
                <th>Description</th>
              </tr>
            </thead>
            <tbody>
              {toolsList.map((t) => {
                const blocked = t.is_write && readOnlyMode;
                return (
                  <tr key={t.name}>
                    <td style={{ fontFamily: "monospace", color: "#38bdf8" }}>{t.name}</td>
                    <td>{t.is_write ? "Write (Guarded)" : "Read-Only"}</td>
                    <td>
                      <span className={`pill ${blocked ? "err" : "ok"}`}>
                        {blocked ? "Disabled by Safe Mode" : "Active"}
                      </span>
                    </td>
                    <td>{t.description}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}