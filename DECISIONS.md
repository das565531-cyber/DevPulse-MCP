# Architectural & Engineering Decisions

## 1. `httpx.AsyncClient` over `PyGithub`
- **Decision:** Built a lightweight async wrapper around GitHub's REST API v3 using `httpx` instead of importing `PyGithub`.
- **Trade-off:** Slightly more manual URL/header setup in exchange for native `asyncio` compatibility with `MCPServer`, lower memory overhead, and full control over timeout and HTTP status error messages.

## 2. Filtering Pull Requests from GitHub's `/issues` Endpoint
- **Decision:** Explicitly excluded items containing the `"pull_request"` key inside `github_audit_all_open_issues`.
- **Reason:** GitHub's REST API treats every pull request as an issue internally. Filtering PRs ensures accurate bug counts and prevents noise during issue audits.

## 3. Bounded Concurrency with `asyncio.Semaphore(5)`
- **Decision:** Used `asyncio.gather` capped by `asyncio.Semaphore(5)` when scanning open issues across all repositories.
- **Reason:** Sequential calls scale linearly and feel sluggish across 15+ repos, while unbounded concurrency risks triggering GitHub secondary rate limits (`403`). A concurrency cap of 5 balances speed and stability.

## 4. In-Memory 60-Second TTL Cache over Redis
- **Decision:** Implemented a zero-dependency dictionary TTL cache (`_CACHE`) in `src/github_client.py` for `GET` requests.
- **Reason:** Multi-turn agent conversations frequently query repository lists repeatedly within seconds. A 60s TTL cuts repeat latency from ~500 ms to <2 ms without requiring external infrastructure.

## 5. Two-Step Confirmation Gate for Write Operations
- **Decision:** `github_create_issue` defaults to `confirm=False`, returning a structured preview instead of mutating live GitHub state until re-invoked with `confirm=True`.
- **Reason:** Prevents accidental issue creation from ambiguous prompts while keeping read-only discovery friction-free.

## 6. SQLite Telemetry Decorator (`@track_tool`)
- **Decision:** Wrapped every MCP tool with an async decorator logging execution status and `perf_counter` latency to local SQLite (`audit.db`).
- **Reason:** Provides built-in observability (`system_health_report`) with zero external dependencies.
-