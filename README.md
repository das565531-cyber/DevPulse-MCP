# DevPulse MCP

![DevPulse MCP CI](https://github.com/das565531-cyber/DevPulse-MCP/actions/workflows/ci.yml/badge.svg)

A multi-application **Model Context Protocol (MCP)** server connecting AI agents to **GitHub**, a **local Markdown workspace**, and a **SQLite telemetry engine**—built with async concurrency, TTL caching, confirmation-gated writes, and an automated 50-query evaluation harness.

## Architecture

```mermaid
flowchart LR
    Client["MCP Client / LLM Agent\n(Claude, Cursor, Gemini)"] <-->|stdio / JSON-RPC| Server["DevPulse MCPServer\n(src/server.py)"]
    Server --> GitHub["GitHub REST API\n(Async + 60s TTL Cache)"]
    Server --> Notes["Local Markdown Workspace\n(Path-Traversal Guarded)"]
    Server --> SQLite[("SQLite Telemetry\n(audit.db)")]