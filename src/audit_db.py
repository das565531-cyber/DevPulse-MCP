import sqlite3
import time
from functools import wraps
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / "audit.db"


def init_db() -> None:
    """Create the audit_logs table if it does not exist."""
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp TEXT NOT NULL,
                tool_name TEXT NOT NULL,
                status TEXT NOT NULL,
                latency_ms REAL NOT NULL,
                details TEXT
            )
            """
        )


def log_execution(tool_name: str, status: str, latency_ms: float, details: str = "") -> None:
    """Insert a single tool execution record into SQLite."""
    init_db()
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            "INSERT INTO audit_logs (timestamp, tool_name, status, latency_ms, details) VALUES (datetime('now'), ?, ?, ?, ?)",
            (tool_name, status, round(latency_ms, 2), details[:200]),
        )


def track_tool(func):
    """Decorator that automatically measures execution time and logs outcomes."""
    @wraps(func)
    async def wrapper(*args, **kwargs):
        start = time.perf_counter()
        try:
            result = await func(*args, **kwargs)
            elapsed_ms = (time.perf_counter() - start) * 1000
            status = "error" if isinstance(result, str) and result.startswith("Tool Error:") else "success"
            log_execution(func.__name__, status, elapsed_ms, str(result))
            return result
        except Exception as exc:
            elapsed_ms = (time.perf_counter() - start) * 1000
            log_execution(func.__name__, "exception", elapsed_ms, str(exc))
            return f"Tool Error: Unexpected failure in {func.__name__}: {str(exc)}"

    return wrapper


def fetch_health_stats() -> dict:
    """Aggregate total calls, success rate, and average latency from SQLite."""
    init_db()
    with sqlite3.connect(DB_PATH) as conn:
        row = conn.execute(
            """
            SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS successes,
                AVG(latency_ms) AS avg_latency
            FROM audit_logs
            """
        ).fetchone()

    total = row[0] or 0
    successes = row[1] or 0
    avg_latency = round(row[2] or 0.0, 2)
    success_rate = round((successes / total) * 100, 1) if total > 0 else 100.0
    return {
        "total_calls": total,
        "successful_calls": successes,
        "success_rate_pct": success_rate,
        "avg_latency_ms": avg_latency,
    }
def fetch_recent_logs(limit: int = 15) -> list[dict]:
    """Return the most recent tool executions for the web dashboard table."""
    init_db()
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, timestamp, tool_name, status, latency_ms, details FROM audit_logs ORDER BY id DESC LIMIT ?",
            (limit,),
        ).fetchall()
    return [dict(r) for r in rows]


def fetch_tool_breakdown() -> list[dict]:
    """Return call count and average latency grouped by tool name (for bar charts)."""
    init_db()
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT
                tool_name,
                COUNT(*) AS calls,
                ROUND(AVG(latency_ms), 2) AS avg_latency_ms
            FROM audit_logs
            GROUP BY tool_name
            ORDER BY calls DESC
            """
        ).fetchall()
    return [dict(r) for r in rows]