import asyncio
import functools
import inspect
import os
from pathlib import Path
import sqlite3
import time
from typing import Any

try:
    import psycopg
    from psycopg.rows import dict_row
except ImportError:  # Fallback if psycopg is not installed yet
    psycopg = None
    dict_row = None

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SQLITE_PATH = PROJECT_ROOT / "audit.db"


def _get_database_url() -> str:
    url = os.getenv("DATABASE_URL", "").strip()
    # Normalize postgres:// to postgresql:// for psycopg3 compatibility
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]
    return url


def _is_postgres() -> bool:
    return bool(_get_database_url()) and psycopg is not None


def _pg_connect():
    return psycopg.connect(_get_database_url(), row_factory=dict_row)


def _sqlite_connect():
    conn = sqlite3.connect(SQLITE_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    """Create the tool_telemetry table in PostgreSQL (if DATABASE_URL set) or SQLite."""
    if _is_postgres():
        with _pg_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS tool_telemetry (
                        id SERIAL PRIMARY KEY,
                        tool_name TEXT NOT NULL,
                        status TEXT NOT NULL,
                        latency_ms DOUBLE PRECISION NOT NULL,
                        error_message TEXT,
                        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
                    )
                    """
                )
            conn.commit()
    else:
        with _sqlite_connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS tool_telemetry (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    tool_name TEXT NOT NULL,
                    status TEXT NOT NULL,
                    latency_ms REAL NOT NULL,
                    error_message TEXT,
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP
                )
                """
            )
            conn.commit()


def record_tool_execution(
    tool_name: str, status: str, latency_ms: float, error_message: str | None = None
) -> None:
    """Persist a single MCP tool execution record."""
    try:
        init_db()
        if _is_postgres():
            with _pg_connect() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO tool_telemetry (tool_name, status, latency_ms, error_message)
                        VALUES (%s, %s, %s, %s)
                        """,
                        (tool_name, status, round(latency_ms, 2), error_message),
                    )
                conn.commit()
        else:
            with _sqlite_connect() as conn:
                conn.execute(
                    """
                    INSERT INTO tool_telemetry (tool_name, status, latency_ms, error_message)
                    VALUES (?, ?, ?, ?)
                    """,
                    (tool_name, status, round(latency_ms, 2), error_message),
                )
                conn.commit()
    except Exception:
        # Telemetry should never crash primary tool execution
        pass


def get_telemetry_logs(limit: int = 100) -> list[dict[str, Any]]:
    """Fetch recent raw telemetry records for CSV export or detailed inspection."""
    init_db()
    safe_limit = max(1, min(limit, 1000))
    if _is_postgres():
        with _pg_connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, tool_name, status, latency_ms, error_message,
                           created_at::text AS created_at
                    FROM tool_telemetry
                    ORDER BY id DESC
                    LIMIT %s
                    """,
                    (safe_limit,),
                )
                return list(cur.fetchall())
    else:
        with _sqlite_connect() as conn:
            rows = conn.execute(
                """
                SELECT id, tool_name, status, latency_ms, error_message, created_at
                FROM tool_telemetry
                ORDER BY id DESC
                LIMIT ?
                """,
                (safe_limit,),
            ).fetchall()
            return [dict(r) for r in rows]


def get_telemetry_summary() -> dict[str, Any]:
    """Return aggregated metrics and recent execution logs for the Live Telemetry tab."""
    logs = get_telemetry_logs(limit=50)
    total = len(logs)
    success_count = sum(1 for row in logs if row["status"] == "SUCCESS")
    avg_latency = (
        round(sum(float(row["latency_ms"]) for row in logs) / total, 2)
        if total
        else 0.0
    )
    return {
        "storage_backend": "PostgreSQL (Cloud Persistent)" if _is_postgres() else "SQLite (Local Fallback)",
        "recent_sample_count": total,
        "success_count": success_count,
        "failure_count": total - success_count,
        "avg_latency_ms": avg_latency,
        "recent_logs": logs[:25],
    }


def track_tool(fn):
    """Decorator that records execution status and latency in milliseconds for sync/async MCP tools."""
    tool_name = fn.__name__

    if inspect.iscoroutinefunction(fn):

        @functools.wraps(fn)
        async def async_wrapper(*args, **kwargs):
            start = time.perf_counter()
            try:
                result = await fn(*args, **kwargs)
                elapsed_ms = (time.perf_counter() - start) * 1000.0
                record_tool_execution(tool_name, "SUCCESS", elapsed_ms)
                return result
            except Exception as exc:
                elapsed_ms = (time.perf_counter() - start) * 1000.0
                record_tool_execution(tool_name, "ERROR", elapsed_ms, str(exc))
                raise

        return async_wrapper

    @functools.wraps(fn)
    def sync_wrapper(*args, **kwargs):
        start = time.perf_counter()
        try:
            result = fn(*args, **kwargs)
            elapsed_ms = (time.perf_counter() - start) * 1000.0
            record_tool_execution(tool_name, "SUCCESS", elapsed_ms)
            return result
        except Exception as exc:
            elapsed_ms = (time.perf_counter() - start) * 1000.0
            record_tool_execution(tool_name, "ERROR", elapsed_ms, str(exc))
            raise

    return sync_wrapper