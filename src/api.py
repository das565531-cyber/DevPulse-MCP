import json
import os
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from google import genai
from google.genai import types

from src.server import (
    mcp,
    github_list_repos,
    github_audit_all_open_issues,
    github_create_issue,
    notes_search_files,
    notes_read_file,
    notes_write_file,
    git_local_status,
    code_search_pattern,
    web_fetch_url,
    system_health_report,
)
from src.audit_db import fetch_health_stats, fetch_recent_logs, fetch_tool_breakdown

load_dotenv()

app = FastAPI(title="DevPulse MCP Web Gateway")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

SERVER_STATE = {"read_only_mode": False}

# Both of these tools create/modify data, so Read-Only Mode blocks both of them
WRITE_TOOLS = {"github_create_issue", "notes_write_file"}

TOOL_REGISTRY = {
    "github_list_repos": github_list_repos,
    "github_audit_all_open_issues": github_audit_all_open_issues,
    "github_create_issue": github_create_issue,
    "notes_search_files": notes_search_files,
    "notes_read_file": notes_read_file,
    "notes_write_file": notes_write_file,
    "git_local_status": git_local_status,
    "code_search_pattern": code_search_pattern,
    "web_fetch_url": web_fetch_url,
    "system_health_report": system_health_report,
}


class ChatRequest(BaseModel):
    message: str


class ApprovalRequest(BaseModel):
    repo_name: str
    title: str
    body: str = ""
    labels: str = ""


class ModeRequest(BaseModel):
    read_only_mode: bool


async def get_gemini_tools() -> list[types.Tool]:
    """Send available MCP tools to Gemini (hiding WRITE_TOOLS when Read-Only Mode is ON)."""
    mcp_tools = await mcp.list_tools()
    declarations = []
    for t in mcp_tools:
        if SERVER_STATE["read_only_mode"] and t.name in WRITE_TOOLS:
            continue
        declarations.append(
            types.FunctionDeclaration(
                name=t.name,
                description=t.description or "",
                parameters=t.input_schema or {"type": "object", "properties": {}},
            )
        )
    return [types.Tool(function_declarations=declarations)]


@app.post("/api/chat")
async def chat_with_mcp(req: ChatRequest):
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        return {"reply": "Error: GEMINI_API_KEY is missing in .env", "tool_used": None}

    client = genai.Client(api_key=api_key)
    gemini_tools = await get_gemini_tools()

    system_instruction = (
        "You are DevPulse AI, a developer assistant connected to GitHub, local workspace notes, "
        "local Git/codebase inspection, and live web documentation. "
        "Use the available tools whenever asked about repositories, open issues, local notes, "
        "local git status, code searches, URLs, or server health."
    )

    response = client.models.generate_content(
        model="gemini-3.5-flash-lite",
        contents=req.message,
        config=types.GenerateContentConfig(
            system_instruction=system_instruction,
            tools=gemini_tools,
            temperature=0.0,
        ),
    )

    # Case 1: No tool needed
    if not response.function_calls:
        return {
            "reply": response.text or "No response generated.",
            "tool_used": None,
            "pending_approval": None,
        }

    fc = response.function_calls[0]
    tool_name = fc.name
    tool_args = dict(fc.args or {})

    # Case 2: GitHub Issue creation -> Send Approval Card to React UI
    if tool_name == "github_create_issue":
        if SERVER_STATE["read_only_mode"]:
            return {
                "reply": "Blocked: Server is in Read-Only Mode. Turn it off to create issues.",
                "tool_used": tool_name,
                "pending_approval": None,
            }
        await github_create_issue(
            repo_name=tool_args.get("repo_name", ""),
            title=tool_args.get("title", ""),
            body=tool_args.get("body", ""),
            labels=tool_args.get("labels", ""),
            confirm=False,
        )
        return {
            "reply": "I prepared a GitHub issue draft. Please review and approve it below:",
            "tool_used": tool_name,
            "pending_approval": {
                "repo_name": tool_args.get("repo_name", ""),
                "title": tool_args.get("title", ""),
                "body": tool_args.get("body", ""),
                "labels": tool_args.get("labels", ""),
            },
        }

    # Case 3: Local Note writing -> Blocked if Read-Only Mode is ON
    if tool_name == "notes_write_file":
        if SERVER_STATE["read_only_mode"]:
            return {
                "reply": "Blocked: Server is in Read-Only Mode. Turn it off to save notes.",
                "tool_used": tool_name,
                "pending_approval": None,
            }
        res_text = await notes_write_file(
            filename=tool_args.get("filename", "note.md"),
            content=tool_args.get("content", ""),
            confirm=True,
        )
        return {"reply": res_text, "tool_used": tool_name, "pending_approval": None}

    # Case 4: Any Read-Only tool -> Execute and summarize
    tool_fn = TOOL_REGISTRY.get(tool_name)
    if not tool_fn:
        return {"reply": f"Unknown tool requested: {tool_name}", "tool_used": tool_name}

    raw_tool_output = await tool_fn(**tool_args)

    followup = client.models.generate_content(
        model="gemini-3.5-flash-lite",
        contents=[
            types.Content(role="user", parts=[types.Part.from_text(text=req.message)]),
            response.candidates[0].content,
            types.Content(
                role="user",
                parts=[
                    types.Part.from_function_response(
                        name=tool_name,
                        response={"result": raw_tool_output},
                    )
                ],
            ),
        ],
        config=types.GenerateContentConfig(system_instruction=system_instruction),
    )

    return {
        "reply": followup.text or str(raw_tool_output),
        "tool_used": tool_name,
        "tool_args": tool_args,
        "raw_output": raw_tool_output,
        "pending_approval": None,
    }


@app.post("/api/approve")
async def approve_issue(req: ApprovalRequest):
    if SERVER_STATE["read_only_mode"]:
        return {"status": "blocked", "message": "Read-Only Mode is active."}

    result = await github_create_issue(
        repo_name=req.repo_name,
        title=req.title,
        body=req.body,
        labels=req.labels,
        confirm=True,
    )
    return {"status": "executed", "message": result}


@app.get("/api/telemetry")
async def get_telemetry():
    return {
        "summary": fetch_health_stats(),
        "by_tool": fetch_tool_breakdown(),
        "recent_logs": fetch_recent_logs(15),
    }


@app.get("/api/evals")
async def get_eval_results():
    results_file = ROOT_DIR / "evals" / "latest_results.json"
    if not results_file.exists():
        return {"error": "No evaluation report found yet. Run python evals/run_eval.py first."}
    return json.loads(results_file.read_text(encoding="utf-8"))


@app.get("/api/tools")
async def list_registered_tools():
    mcp_tools = await mcp.list_tools()
    return {
        "read_only_mode": SERVER_STATE["read_only_mode"],
        "tools": [
            {
                "name": t.name,
                "description": (t.description or "").strip().split("\n")[0],
                "is_write": t.name in WRITE_TOOLS,
            }
            for t in mcp_tools
        ],
    }


@app.post("/api/mode")
async def toggle_read_only(req: ModeRequest):
    SERVER_STATE["read_only_mode"] = req.read_only_mode
    return {"read_only_mode": SERVER_STATE["read_only_mode"]}