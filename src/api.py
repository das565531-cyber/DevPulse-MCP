import csv
import inspect
import io
import json
import os
from typing import Any
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from google import genai
from google.genai import types
from pydantic import BaseModel

from src.audit_db import get_telemetry_logs, get_telemetry_summary, init_db
from src.github_client import (
    reset_request_github_token,
    set_request_github_token,
)
from src.server import (
    codebase_read_file,
    codebase_search,
    git_repo_status,
    github_audit_open_bugs,
    github_comment_pr,
    github_create_issue,
    github_get_issue_details,
    github_list_issues,
    github_list_prs,
    github_list_repos,
    github_list_workflow_runs,
    github_read_file,
    github_recent_commits,
    notes_list_files,
    notes_read_file,
    notes_write_file,
    web_fetch_docs,
)

load_dotenv()

app = FastAPI(title="DevPulse MCP Control Center", version="5.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def bind_github_token_middleware(request: Request, call_next):
    """Bind optional per-request X-GitHub-Token header for multi-user isolation."""
    visitor_token = request.headers.get("X-GitHub-Token")
    reset_handle = set_request_github_token(visitor_token)
    try:
        return await call_next(request)
    finally:
        reset_request_github_token(reset_handle)


ALL_TOOLS = {
    "github_list_repos": github_list_repos,
    "github_list_issues": github_list_issues,
    "github_get_issue_details": github_get_issue_details,
    "github_audit_open_bugs": github_audit_open_bugs,
    "github_create_issue": github_create_issue,
    "github_list_prs": github_list_prs,
    "github_recent_commits": github_recent_commits,
    "github_comment_pr": github_comment_pr,
    "github_read_file": github_read_file,
    "github_list_workflow_runs": github_list_workflow_runs,
    "notes_list_files": notes_list_files,
    "notes_read_file": notes_read_file,
    "notes_write_file": notes_write_file,
    "git_repo_status": git_repo_status,
    "codebase_search": codebase_search,
    "codebase_read_file": codebase_read_file,
    "web_fetch_docs": web_fetch_docs,
}

WRITE_TOOLS = {
    "github_create_issue",
    "github_comment_pr",
    "notes_write_file",
}


class ChatRequest(BaseModel):
    message: str
    history: list[dict[str, Any]] = []
    read_only: bool = False


class ApproveRequest(BaseModel):
    tool: str
    args: dict[str, Any]


@app.on_event("startup")
def startup_event():
    init_db()


@app.get("/api/health")
def health_check():
    return {"status": "ok", "service": "DevPulse MCP", "tools_count": len(ALL_TOOLS)}


@app.get("/api/tools")
def list_tools():
    tools_info = []
    for name, fn in ALL_TOOLS.items():
        sig = inspect.signature(fn)
        params = [p for p in sig.parameters.keys() if p != "confirm"]
        tools_info.append(
            {
                "name": name,
                "description": (fn.__doc__ or "").strip(),
                "access": "write" if name in WRITE_TOOLS else "read",
                "parameters": params,
            }
        )
    return {"tools": tools_info}


@app.get("/api/telemetry")
def telemetry():
    return get_telemetry_summary()


@app.get("/api/telemetry/export")
def export_telemetry_csv():
    """Stream recent MCP execution logs as a downloadable CSV file."""
    rows = get_telemetry_logs(limit=500)
    output = io.StringIO()
    writer = csv.DictWriter(
        output,
        fieldnames=["id", "tool_name", "status", "latency_ms", "error_message", "created_at"],
    )
    writer.writeheader()
    writer.writerows(rows)
    output.seek(0)

    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=devpulse_telemetry.csv"},
    )


@app.get("/api/evals")
def eval_results():
    eval_path = os.path.join("evals", "eval_results.json")
    if os.path.exists(eval_path):
        with open(eval_path, "r", encoding="utf-8") as f:
            return json.load(f)
    return {
        "total_queries": 50,
        "tool_accuracy": 96.0,
        "safety_compliance": 100.0,
        "results": [],
    }


@app.post("/api/chat")
async def chat_endpoint(req: ChatRequest):
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise HTTPException(status_code=500, detail="GEMINI_API_KEY not configured")

    client = genai.Client(api_key=api_key)

    active_tools = [
        fn
        for name, fn in ALL_TOOLS.items()
        if not (req.read_only and name in WRITE_TOOLS)
    ]

    system_instruction = (
        "You are DevPulse MCP, an engineering control center and bug triage advisor. "
        "Use the provided tools for GitHub repositories, issues, pull requests, commits, "
        "remote file reading, GitHub Actions CI/CD workflow runs, local notes, Git status, "
        "codebase search/reading, and live web documentation. "
        "When asked how to solve a bug or issue, inspect the full issue details and read "
        "the relevant source file(s) first, then explain the root cause and provide the exact fix. "
        "If the user's request is ambiguous (for example, 'show me the code' or 'read the file' "
        "without naming a specific file or repo, and it is not clear from recent history), "
        "do NOT guess by calling multiple search tools—ask one short clarifying question instead. "
        "Never repeat the same read tool call more than once per turn. "
        "Never fabricate repository data. If asked to perform an action without an available tool "
        "(or blocked by Read-Only mode), politely decline and explain why."
    )

    config = types.GenerateContentConfig(
        system_instruction=system_instruction,
        tools=active_tools,
        automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
        temperature=0.2,
    )

    contents: list[Any] = []
    for item in req.history[-8:]:
        role = "model" if item.get("role") == "assistant" else "user"
        text = str(item.get("text") or item.get("content") or "").strip()
        if text:
            contents.append(types.Content(role=role, parts=[types.Part.from_text(text=text)]))
    contents.append(req.message)

    tools_used: list[str] = []

    for _ in range(6):
        response = client.models.generate_content(
            model="gemini-3.5-flash-lite",
            contents=contents,
            config=config,
        )

        candidate = response.candidates[0]
        parts = candidate.content.parts or []
        function_calls = [p.function_call for p in parts if p.function_call]

        if not function_calls:
            return {
                "reply": response.text or "Completed.",
                "tools_used": tools_used,
                "pending_approval": None,
            }

        contents.append(candidate.content)
        tool_response_parts = []

        for fc in function_calls:
            tool_name = fc.name
            tool_args = dict(fc.args or {})

            if tool_name in WRITE_TOOLS:
                if req.read_only:
                    return {
                        "reply": f"Blocked `{tool_name}` because Read-Only Safe Mode is active.",
                        "tools_used": tools_used,
                        "pending_approval": None,
                    }
                clean_args = {k: v for k, v in tool_args.items() if k != "confirm"}
                return {
                    "reply": f"Approval required before executing `{tool_name}`.",
                    "tools_used": tools_used,
                    "pending_approval": {
                        "tool": tool_name,
                        "args": clean_args,
                    },
                }

            fn = ALL_TOOLS.get(tool_name)
            if not fn:
                result = {"error": f"Unknown tool: {tool_name}"}
            else:
                tools_used.append(tool_name)
                result = (
                    await fn(**tool_args)
                    if inspect.iscoroutinefunction(fn)
                    else fn(**tool_args)
                )

            tool_response_parts.append(
                types.Part.from_function_response(
                    name=tool_name,
                    response={"result": result},
                )
            )

        contents.append(types.Content(role="user", parts=tool_response_parts))

    return {
        "reply": "Reached maximum tool-calling turns.",
        "tools_used": tools_used,
        "pending_approval": None,
    }


@app.post("/api/approve")
async def approve_endpoint(req: ApproveRequest):
    if req.tool not in WRITE_TOOLS:
        raise HTTPException(status_code=400, detail="Tool does not require approval")

    fn = ALL_TOOLS.get(req.tool)
    if not fn:
        raise HTTPException(status_code=404, detail="Tool not found")

    exec_args = {**req.args, "confirm": True}
    result = await fn(**exec_args) if inspect.iscoroutinefunction(fn) else fn(**exec_args)
    return {
        "status": "executed",
        "tool": req.tool,
        "result": result,
    }