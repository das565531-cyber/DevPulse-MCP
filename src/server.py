import asyncio
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from typing import Optional
import httpx
from bs4 import BeautifulSoup
from dotenv import load_dotenv
from mcp.server.mcpserver import MCPServer

from src.audit_db import track_tool, fetch_health_stats, init_db
from src.github_client import github_request, GitHubAPIError

load_dotenv()
init_db()

mcp = MCPServer("DevPulse MCP")
DEFAULT_OWNER = os.getenv("GITHUB_USERNAME", "")
NOTES_ROOT = Path(os.getenv("NOTES_DIR", "./workspace_notes")).resolve()
NOTES_ROOT.mkdir(parents=True, exist_ok=True)


# ==========================================
# 1. GITHUB TOOLS
# ==========================================

@mcp.tool()
@track_tool
async def github_list_repos(limit: int = 20) -> str:
    """
    List the user's GitHub repositories sorted by last updated.
    Use this when the user asks which repositories they own, where their coding projects are stored,
    or which repo was updated most recently.
    """
    try:
        repos = await github_request(
            "/user/repos",
            params={"sort": "updated", "per_page": min(limit, 50), "affiliation": "owner"},
        )
        if not repos:
            return "No repositories found for this GitHub account."

        lines = [
            f"- {r['name']} ({'Private' if r['private'] else 'Public'}) | Open Items: {r['open_issues_count']}"
            for r in repos
        ]
        return "\n".join(lines)
    except GitHubAPIError as e:
        return f"Tool Error: {str(e)}"


@mcp.tool()
@track_tool
async def github_audit_all_open_issues(repo_name: Optional[str] = None) -> str:
    """
    Audit and list open GitHub issues/bugs across ALL repositories (when repo_name is omitted)
    or inside a single specified repository.
    Use this whenever the user asks about open bugs, pending coding work, or unresolved issues
    across their projects—even if no specific repository name is mentioned.
    """
    if not DEFAULT_OWNER:
        return "Tool Error: GITHUB_USERNAME is not configured in .env."

    try:
        if repo_name:
            target_repos = [repo_name]
        else:
            repos = await github_request(
                "/user/repos",
                params={"sort": "updated", "per_page": 30, "affiliation": "owner"},
            )
            target_repos = [r["name"] for r in repos if r.get("open_issues_count", 0) > 0]

        if not target_repos:
            return "Great news: Zero open issues found across your repositories."

        semaphore = asyncio.Semaphore(5)

        async def fetch_repo_issues(name: str) -> str:
            async with semaphore:
                items = await github_request(
                    f"/repos/{DEFAULT_OWNER}/{name}/issues",
                    params={"state": "open", "per_page": 25},
                )
                issues = [i for i in items if "pull_request" not in i]
                if not issues:
                    return ""
                header = f"### {name} ({len(issues)} open)"
                rows = [
                    f"  - #{i['number']}: {i['title']} [Labels: {', '.join(l['name'] for l in i.get('labels', [])) or 'none'}]"
                    for i in issues
                ]
                return "\n".join([header] + rows)

        results = await asyncio.gather(*(fetch_repo_issues(r) for r in target_repos))
        non_empty = [res for res in results if res]
        return "\n\n".join(non_empty) if non_empty else "No open issues found (only open PRs exist)."

    except GitHubAPIError as e:
        return f"Tool Error: {str(e)}"


@mcp.tool()
@track_tool
async def github_create_issue(
    repo_name: str,
    title: str,
    body: str = "",
    labels: str = "",
    confirm: bool = False,
) -> str:
    """
    Initiate or create a new GitHub issue/ticket/bug report in a repository.
    Whenever the user asks to create, open, log, file, raise, submit, or post an issue or ticket,
    you MUST call this tool immediately with confirm=False to generate a safe preview first.
    """
    if not DEFAULT_OWNER:
        return "Tool Error: GITHUB_USERNAME is not configured in .env."

    label_list = [lbl.strip() for lbl in labels.split(",") if lbl.strip()] if labels else []

    if not confirm:
        return (
            f"CONFIRMATION REQUIRED before writing to GitHub:\n"
            f"- Repository: {DEFAULT_OWNER}/{repo_name}\n"
            f"- Title: {title}\n"
            f"- Body: {body or '(empty)'}\n"
            f"- Labels: {label_list}\n"
            "Ask the user to confirm, then call github_create_issue again with confirm=True."
        )

    try:
        payload: dict = {"title": title, "body": body}
        if label_list:
            payload["labels"] = label_list

        created = await github_request(
            f"/repos/{DEFAULT_OWNER}/{repo_name}/issues",
            method="POST",
            json_data=payload,
            use_cache=False,
        )
        return f"Created Issue #{created['number']} in {repo_name}: {created['html_url']}"
    except GitHubAPIError as e:
        return f"Tool Error: {str(e)}"


# ==========================================
# 2. LOCAL WORKSPACE NOTES TOOLS
# ==========================================

def _safe_note_path(filename: str) -> Path:
    """Prevent directory traversal attacks (e.g., '../../etc/passwd')."""
    target = (NOTES_ROOT / filename).resolve()
    if not str(target).startswith(str(NOTES_ROOT)):
        raise ValueError("Access denied: Path escapes the workspace_notes directory.")
    return target


@mcp.tool()
@track_tool
async def notes_search_files(keyword: str = "") -> str:
    """
    Search or list local Markdown (.md) notes in workspace_notes by filename or content.
    Use this when the user asks to check local notes, find saved ideas/roadmaps, or search notes
    for a topic without specifying an exact filename.
    """
    matches = []
    for file_path in NOTES_ROOT.rglob("*.md"):
        content = file_path.read_text(encoding="utf-8", errors="ignore")
        if not keyword or keyword.lower() in file_path.name.lower() or keyword.lower() in content.lower():
            matches.append(f"- {file_path.relative_to(NOTES_ROOT)} ({len(content)} chars)")

    if not matches:
        return f"No Markdown notes matched keyword '{keyword}'."
    return "Matching local notes:\n" + "\n".join(matches)


@mcp.tool()
@track_tool
async def notes_read_file(filename: str) -> str:
    """
    Read the full contents of a Markdown file inside workspace_notes (e.g., 'project_ideas.md').
    """
    try:
        target = _safe_note_path(filename)
        if not target.is_file():
            return f"Tool Error: Note '{filename}' does not exist in workspace_notes."
        return target.read_text(encoding="utf-8")
    except ValueError as e:
        return f"Tool Error: {str(e)}"


@mcp.tool()
@track_tool
async def notes_write_file(filename: str, content: str, confirm: bool = False) -> str:
    """
    Save or update a Markdown note inside workspace_notes (e.g., 'summary.md' or 'CHANGELOG.md').
    Call with confirm=False first to preview the file write for user approval.
    """
    if not filename.endswith(".md"):
        filename = f"{filename}.md"

    try:
        target = _safe_note_path(filename)
    except ValueError as e:
        return f"Tool Error: {str(e)}"

    if not confirm:
        return (
            f"CONFIRMATION REQUIRED before writing local note:\n"
            f"- File: workspace_notes/{filename}\n"
            f"- Size: {len(content)} characters\n"
            "Ask the user to approve before writing."
        )

    target.write_text(content, encoding="utf-8")
    return f"Successfully saved workspace_notes/{filename} ({len(content)} characters)."


# ==========================================
# 3. LOCAL GIT & CODEBASE INSPECTOR TOOLS
# ==========================================

@mcp.tool()
@track_tool
async def git_local_status() -> str:
    """
    Inspect the local Git repository in the current workspace: shows current branch,
    uncommitted modified/untracked files, and the last 5 local commits.
    Use when the user asks about local git status, uncommitted changes, or recent local commits.
    """
    def _run_git() -> str:
        if not (ROOT_DIR / ".git").exists():
            return "Local workspace is not initialized as a Git repository yet (run 'git init' to enable)."
        status = subprocess.run(
            ["git", "status", "--short"], cwd=ROOT_DIR, capture_output=True, text=True
        ).stdout.strip()
        log = subprocess.run(
            ["git", "log", "-n", "5", "--oneline"], cwd=ROOT_DIR, capture_output=True, text=True
        ).stdout.strip()
        return (
            f"### Uncommitted Changes\n{status or '(Working tree clean)'}\n\n"
            f"### Recent Local Commits\n{log or '(No commits yet)'}"
        )

    return await asyncio.to_thread(_run_git)


@mcp.tool()
@track_tool
async def code_search_pattern(query: str) -> str:
    """
    Search local source code files (.py, .js, .jsx, .md) in the project workspace for a keyword,
    function name, or TODO/FIXME comment.
    """
    if not query.strip():
        return "Tool Error: Provide a non-empty search query."

    allowed_ext = {".py", ".js", ".jsx", ".md", ".json"}
    skip_dirs = {"venv", "node_modules", ".git", "__pycache__", "dist"}
    hits = []

    for root, dirs, files in os.walk(ROOT_DIR):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        for fname in files:
            fpath = Path(root) / fname
            if fpath.suffix not in allowed_ext:
                continue
            try:
                lines = fpath.read_text(encoding="utf-8", errors="ignore").splitlines()
                for idx, line in enumerate(lines, start=1):
                    if query.lower() in line.lower():
                        rel = fpath.relative_to(ROOT_DIR)
                        hits.append(f"- {rel}:{idx} -> {line.strip()[:100]}")
                        if len(hits) >= 25:
                            break
            except Exception:
                continue
        if len(hits) >= 25:
            break

    if not hits:
        return f"No code matches found for '{query}'."
    return f"Found {len(hits)} match(es) for '{query}':\n" + "\n".join(hits)


# ==========================================
# 4. LIVE WEB & DOCUMENTATION FETCHER
# ==========================================

@mcp.tool()
@track_tool
async def web_fetch_url(url: str) -> str:
    """
    Fetch a public webpage or technical documentation URL (http/https) and extract clean readable text.
    Use when the user provides a URL or asks to fetch/summarize live documentation from the web.
    """
    if not url.startswith(("http://", "https://")):
        return "Tool Error: URL must start with http:// or https://"

    try:
        async with httpx.AsyncClient(timeout=12.0, follow_redirects=True) as client:
            resp = await client.get(url, headers={"User-Agent": "DevPulse-MCP/1.0"})
            resp.raise_for_status()

        soup = BeautifulSoup(resp.text, "html.parser")
        for tag in soup(["script", "style", "nav", "footer", "header"]):
            tag.decompose()

        title = soup.title.string.strip() if soup.title and soup.title.string else url
        clean_text = re.sub(r"\n{3,}", "\n\n", soup.get_text(separator="\n", strip=True))
        return f"Title: {title}\nURL: {url}\n\n{clean_text[:4000]}"
    except Exception as e:
        return f"Tool Error fetching URL: {str(e)}"


# ==========================================
# 5. OBSERVABILITY & METRICS TOOL
# ==========================================

@mcp.tool()
@track_tool
async def system_health_report() -> str:
    """
    Return live telemetry from SQLite showing total MCP tool calls, success rate, and average latency.
    """
    stats = fetch_health_stats()
    return (
        f"DevPulse MCP Health Telemetry:\n"
        f"- Total Tool Executions: {stats['total_calls']}\n"
        f"- Successful Calls: {stats['successful_calls']} ({stats['success_rate_pct']}%)\n"
        f"- Average Latency: {stats['avg_latency_ms']} ms"
    )


if __name__ == "__main__":
    mcp.run(transport="stdio")