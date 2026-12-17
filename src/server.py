import asyncio
import base64
import os
from pathlib import Path
import subprocess
from typing import Any
from bs4 import BeautifulSoup
from dotenv import load_dotenv
import httpx
from mcp.server.fastmcp import FastMCP

from src.audit_db import track_tool
from src.github_client import GitHubClient

load_dotenv()

mcp = FastMCP("DevPulse MCP")
github_client = GitHubClient()

PROJECT_ROOT = Path(__file__).resolve().parent.parent
NOTES_DIR = PROJECT_ROOT / "workspace_notes"
NOTES_DIR.mkdir(parents=True, exist_ok=True)

BLOCKED_READ_PARTS = {".git", ".env", "venv", ".venv", "node_modules", "__pycache__"}
BLOCKED_REMOTE_NAMES = (".env", ".pem", ".key", "id_rsa")


def _safe_note_path(filename: str) -> Path:
    """Resolve a filename safely inside workspace_notes/, blocking path traversal."""
    if not filename or Path(filename).is_absolute():
        raise ValueError("Note filename must be a relative path.")

    base = NOTES_DIR.resolve()
    candidate = (base / filename).resolve()
    try:
        candidate.relative_to(base)
    except ValueError as exc:
        raise ValueError("Directory traversal outside workspace_notes is blocked.") from exc

    if candidate == base:
        raise ValueError("Filename cannot point to the notes directory itself.")
    return candidate


def _safe_project_file_path(relative_path: str) -> Path:
    """Resolve a project-relative path safely inside PROJECT_ROOT, blocking secrets."""
    if not relative_path or Path(relative_path).is_absolute():
        raise ValueError("Path must be relative to the project root.")

    candidate = (PROJECT_ROOT / relative_path).resolve()
    try:
        candidate.relative_to(PROJECT_ROOT)
    except ValueError as exc:
        raise ValueError("Directory traversal outside project root is blocked.") from exc

    for part in candidate.relative_to(PROJECT_ROOT).parts:
        if part in BLOCKED_READ_PARTS or part.startswith(".env"):
            raise ValueError(f"Access to protected path segment '{part}' is blocked.")

    return candidate


def _resolve_repo_full_name(repo: str) -> str:
    """Accept either 'RepoName' or 'owner/RepoName'."""
    if "/" in repo:
        return repo.strip()
    owner = os.getenv("GITHUB_USERNAME", "das565531-cyber").strip()
    return f"{owner}/{repo.strip()}"


# ---------------------------------------------------------------------------
# 1. GitHub Tools (10 Tools: 8 Read, 2 Guarded Write)
# ---------------------------------------------------------------------------


@mcp.tool()
@track_tool
async def github_list_repos(limit: int = 20) -> list[dict[str, Any]]:
    """List repositories for the authenticated GitHub user or default owner."""
    safe_limit = max(1, min(limit, 50))
    try:
        repos = await github_client.get(
            "/user/repos",
            params={"sort": "updated", "per_page": safe_limit},
        )
    except httpx.HTTPStatusError:
        owner = os.getenv("GITHUB_USERNAME", "das565531-cyber").strip()
        repos = await github_client.get(
            f"/users/{owner}/repos",
            params={"sort": "updated", "per_page": safe_limit},
        )

    return [
        {
            "name": r["name"],
            "full_name": r["full_name"],
            "private": r.get("private", False),
            "description": r.get("description") or "",
            "default_branch": r.get("default_branch", "main"),
            "open_issues_count": r.get("open_issues_count", 0),
            "url": r["html_url"],
        }
        for r in repos
    ]


@mcp.tool()
@track_tool
async def github_list_issues(repo: str, state: str = "open") -> list[dict[str, Any]]:
    """List issues for a specific GitHub repository (excluding pull requests)."""
    full_repo = _resolve_repo_full_name(repo)
    items = await github_client.get(
        f"/repos/{full_repo}/issues",
        params={"state": state, "per_page": 30},
    )
    return [
        {
            "number": item["number"],
            "title": item["title"],
            "state": item["state"],
            "labels": [lbl["name"] for lbl in item.get("labels", [])],
            "url": item["html_url"],
        }
        for item in items
        if "pull_request" not in item
    ]


@mcp.tool()
@track_tool
async def github_get_issue_details(repo: str, issue_number: int) -> dict[str, Any]:
    """Read the full description, labels, and comments of a specific GitHub issue for bug diagnosis."""
    full_repo = _resolve_repo_full_name(repo)
    issue = await github_client.get(f"/repos/{full_repo}/issues/{issue_number}")
    comments = await github_client.get(
        f"/repos/{full_repo}/issues/{issue_number}/comments"
    )
    return {
        "number": issue["number"],
        "title": issue["title"],
        "state": issue["state"],
        "labels": [lbl["name"] for lbl in issue.get("labels", [])],
        "body": issue.get("body") or "(No description provided)",
        "comments": [
            {"author": cm["user"]["login"], "body": cm["body"]}
            for cm in comments
        ],
        "url": issue["html_url"],
    }


@mcp.tool()
@track_tool
async def github_audit_open_bugs(max_repos: int = 10) -> dict[str, Any]:
    """Concurrently scan multiple GitHub repositories and summarize all open issues/bugs."""
    repos = await github_list_repos(limit=max_repos)
    semaphore = asyncio.Semaphore(5)

    async def scan_repo(repo_info: dict[str, Any]) -> dict[str, Any]:
        async with semaphore:
            try:
                issues = await github_list_issues(repo_info["full_name"], state="open")
            except Exception as exc:
                return {"repo": repo_info["full_name"], "error": str(exc), "issues": []}
            return {"repo": repo_info["full_name"], "issues": issues}

    results = await asyncio.gather(*(scan_repo(r) for r in repos))
    flagged = [r for r in results if r["issues"]]
    total_open = sum(len(r["issues"]) for r in flagged)
    return {
        "scanned_repos": len(repos),
        "total_open_issues": total_open,
        "repositories_with_issues": flagged,
    }


@mcp.tool()
@track_tool
async def github_create_issue(
    repo: str, title: str, body: str = "", confirm: bool = False
) -> dict[str, Any]:
    """Create a new GitHub issue (requires Human-in-the-Loop confirmation)."""
    full_repo = _resolve_repo_full_name(repo)
    if not confirm:
        return {
            "status": "confirmation_required",
            "tool": "github_create_issue",
            "repo": full_repo,
            "title": title,
            "body": body,
        }

    created = await github_client.post(
        f"/repos/{full_repo}/issues",
        payload={"title": title, "body": body},
    )
    return {
        "status": "created",
        "repo": full_repo,
        "number": created.get("number"),
        "title": created.get("title"),
        "url": created.get("html_url"),
    }


@mcp.tool()
@track_tool
async def github_list_prs(repo: str, state: str = "open") -> list[dict[str, Any]]:
    """List pull requests for a GitHub repository (state: open, closed, or all)."""
    full_repo = _resolve_repo_full_name(repo)
    prs = await github_client.get(
        f"/repos/{full_repo}/pulls",
        params={"state": state, "per_page": 20},
    )
    return [
        {
            "number": pr["number"],
            "title": pr["title"],
            "state": pr["state"],
            "author": pr["user"]["login"],
            "branch": f"{pr['head']['ref']} -> {pr['base']['ref']}",
            "url": pr["html_url"],
        }
        for pr in prs
    ]


@mcp.tool()
@track_tool
async def github_recent_commits(repo: str, limit: int = 10) -> list[dict[str, Any]]:
    """Fetch the most recent commits on a GitHub repository."""
    full_repo = _resolve_repo_full_name(repo)
    safe_limit = max(1, min(limit, 30))
    commits = await github_client.get(
        f"/repos/{full_repo}/commits",
        params={"per_page": safe_limit},
    )
    return [
        {
            "sha": c["sha"][:7],
            "message": c["commit"]["message"].splitlines()[0],
            "author": c["commit"]["author"]["name"],
            "date": c["commit"]["author"]["date"],
            "url": c["html_url"],
        }
        for c in commits
    ]


@mcp.tool()
@track_tool
async def github_comment_pr(
    repo: str, pr_number: int, comment: str, confirm: bool = False
) -> dict[str, Any]:
    """Post a review or status comment on a GitHub Pull Request (requires Human-in-the-Loop confirmation)."""
    full_repo = _resolve_repo_full_name(repo)
    if not confirm:
        return {
            "status": "confirmation_required",
            "tool": "github_comment_pr",
            "repo": full_repo,
            "pr_number": pr_number,
            "comment": comment,
        }

    created = await github_client.post(
        f"/repos/{full_repo}/issues/{pr_number}/comments",
        payload={"body": comment},
    )
    return {
        "status": "comment_posted",
        "repo": full_repo,
        "pr_number": pr_number,
        "comment_url": created.get("html_url"),
    }


@mcp.tool()
@track_tool
async def github_read_file(
    repo: str, file_path: str, ref: str = "", max_lines: int = 500
) -> dict[str, Any]:
    """Read a source file or list a directory inside any remote GitHub repository."""
    full_repo = _resolve_repo_full_name(repo)
    clean_path = file_path.strip().lstrip("/")

    if ".." in clean_path or any(name in clean_path.lower() for name in BLOCKED_REMOTE_NAMES):
        return {"error": f"Access to '{clean_path}' is blocked for security."}

    params = {"ref": ref.strip()} if ref.strip() else None
    try:
        data = await github_client.get(
            f"/repos/{full_repo}/contents/{clean_path}",
            params=params,
        )
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code == 404:
            return {"error": f"File or folder '{clean_path}' not found in {full_repo}."}
        return {"error": f"GitHub API returned HTTP {exc.response.status_code}."}

    if isinstance(data, list):
        return {
            "type": "directory",
            "repo": full_repo,
            "path": clean_path,
            "entries": [
                {"name": item["name"], "type": item["type"], "path": item["path"]}
                for item in data
            ],
        }

    if data.get("encoding") != "base64" or not data.get("content"):
        return {
            "error": "File is binary or too large to display inline.",
            "html_url": data.get("html_url"),
        }

    raw_bytes = base64.b64decode(data["content"])
    text = raw_bytes.decode("utf-8", errors="replace")
    lines = text.splitlines()
    capped = lines[: max(1, min(max_lines, 500))]

    return {
        "type": "file",
        "repo": full_repo,
        "path": data.get("path", clean_path),
        "size": data.get("size"),
        "html_url": data.get("html_url"),
        "total_lines": len(lines),
        "truncated": len(lines) > len(capped),
        "content": "\n".join(capped),
    }


@mcp.tool()
@track_tool
async def github_list_workflow_runs(repo: str, limit: int = 5) -> dict[str, Any]:
    """Check recent GitHub Actions CI/CD workflow runs for a repository."""
    full_repo = _resolve_repo_full_name(repo)
    safe_limit = max(1, min(limit, 20))
    try:
        data = await github_client.get(
            f"/repos/{full_repo}/actions/runs",
            params={"per_page": safe_limit},
        )
    except httpx.HTTPStatusError as exc:
        return {"error": f"Could not fetch workflow runs (HTTP {exc.response.status_code})."}

    runs = data.get("workflow_runs", [])
    summary = [
        {
            "name": run.get("name"),
            "branch": run.get("head_branch"),
            "status": run.get("status"),
            "conclusion": run.get("conclusion") or "in_progress",
            "commit_msg": (run.get("head_commit") or {}).get("message", "").splitlines()[0]
            if (run.get("head_commit") or {}).get("message")
            else "",
            "created_at": run.get("created_at"),
            "url": run.get("html_url"),
        }
        for run in runs
    ]
    return {"repo": full_repo, "runs": summary}


# ---------------------------------------------------------------------------
# 2. Workspace Notes Tools (3 Tools: 2 Read, 1 Guarded Write)
# ---------------------------------------------------------------------------


@mcp.tool()
@track_tool
def notes_list_files() -> list[str]:
    """List all files inside the sandboxed workspace_notes/ directory."""
    NOTES_DIR.mkdir(parents=True, exist_ok=True)
    return sorted(
        p.relative_to(NOTES_DIR).as_posix()
        for p in NOTES_DIR.rglob("*")
        if p.is_file()
    )


@mcp.tool()
@track_tool
def notes_read_file(filename: str) -> dict[str, Any]:
    """Safely read a file inside workspace_notes/."""
    target = _safe_note_path(filename)
    if not target.is_file():
        return {"error": f"Note not found: {filename}"}
    return {
        "filename": filename,
        "content": target.read_text(encoding="utf-8", errors="replace"),
    }


@mcp.tool()
@track_tool
async def notes_write_file(
    filename: str, content: str, confirm: bool = False
) -> dict[str, Any]:
    """Create or overwrite a note inside workspace_notes/ (requires Human-in-the-Loop confirmation)."""
    target = _safe_note_path(filename)
    if not confirm:
        return {
            "status": "confirmation_required",
            "tool": "notes_write_file",
            "filename": filename,
            "preview": content[:200],
        }

    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    return {
        "status": "saved",
        "filename": filename,
        "bytes_written": len(content.encode("utf-8")),
    }


# ---------------------------------------------------------------------------
# 3. Local Git, Codebase & Live Web Docs Tools (4 Read Tools)
# ---------------------------------------------------------------------------


@mcp.tool()
@track_tool
def git_repo_status() -> dict[str, Any]:
    """Inspect the active branch and working tree status of the local Git repository."""
    try:
        branch = subprocess.check_output(
            ["git", "rev-parse", "--abbrev-ref", "HEAD"],
            cwd=PROJECT_ROOT,
            text=True,
            stderr=subprocess.STDOUT,
        ).strip()
        status = subprocess.check_output(
            ["git", "status", "--short"],
            cwd=PROJECT_ROOT,
            text=True,
            stderr=subprocess.STDOUT,
        ).strip()
        return {
            "branch": branch,
            "clean": status == "",
            "changes": status.splitlines() if status else [],
        }
    except Exception as exc:
        return {"error": f"Git status unavailable: {exc}"}


@mcp.tool()
@track_tool
def codebase_search(query: str, max_results: int = 20) -> list[dict[str, Any]]:
    """Search source files in the repository for matching text or function names."""
    if not query or not query.strip():
        return []

    needle = query.strip().lower()
    matches: list[dict[str, Any]] = []
    allowed_exts = {".py", ".js", ".jsx", ".ts", ".tsx", ".md", ".yml", ".yaml", ".json"}

    for path in PROJECT_ROOT.rglob("*"):
        if not path.is_file() or path.suffix.lower() not in allowed_exts:
            continue
        rel = path.relative_to(PROJECT_ROOT)
        if any(part in BLOCKED_READ_PARTS for part in rel.parts):
            continue

        try:
            lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
        except Exception:
            continue

        for line_no, line in enumerate(lines, start=1):
            if needle in line.lower():
                matches.append(
                    {
                        "file": rel.as_posix(),
                        "line": line_no,
                        "snippet": line.strip()[:160],
                    }
                )
                if len(matches) >= max_results:
                    return matches

    return matches


@mcp.tool()
@track_tool
def codebase_read_file(relative_path: str, max_lines: int = 250) -> dict[str, Any]:
    """Safely read a source file inside the repository (blocks .env, .git, and traversal) to diagnose bugs."""
    target = _safe_project_file_path(relative_path)
    if not target.is_file():
        return {"error": f"File not found: {relative_path}"}

    lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
    capped = lines[: max(1, min(max_lines, 500))]
    return {
        "path": relative_path,
        "total_lines": len(lines),
        "truncated": len(lines) > len(capped),
        "content": "\n".join(capped),
    }


@mcp.tool()
@track_tool
async def web_fetch_docs(url: str, max_chars: int = 4000) -> dict[str, Any]:
    """Fetch a live documentation web page and extract clean readable text."""
    if not url.startswith(("http://", "https://")):
        return {"error": "URL must start with http:// or https://"}

    async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
        resp = await client.get(url, headers={"User-Agent": "DevPulse-MCP/3.0"})
        resp.raise_for_status()

    soup = BeautifulSoup(resp.text, "html.parser")
    for tag in soup(["script", "style", "nav", "footer", "header"]):
        tag.decompose()

    text = "\n".join(
        line.strip() for line in soup.get_text("\n").splitlines() if line.strip()
    )
    return {
        "url": url,
        "title": soup.title.string.strip() if soup.title and soup.title.string else url,
        "content": text[:max_chars],
    }


if __name__ == "__main__":
    mcp.run()