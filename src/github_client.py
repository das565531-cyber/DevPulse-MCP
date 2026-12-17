from contextvars import ContextVar
import hashlib
import os
import time
from typing import Any
import httpx

# Request-scoped override token (None = fall back to server's default GITHUB_TOKEN)
_request_github_token: ContextVar[str | None] = ContextVar(
    "request_github_token", default=None
)


def set_request_github_token(token: str | None):
    """Bind an optional per-request GitHub token for the current async context."""
    cleaned = token.strip() if token else None
    return _request_github_token.set(cleaned or None)


def reset_request_github_token(token_reset_handle) -> None:
    """Restore previous async context after the HTTP request completes."""
    _request_github_token.reset(token_reset_handle)


def get_active_github_token(fallback_token: str | None = None) -> str:
    """Return the visitor's X-GitHub-Token if provided, else the server default."""
    return (
        _request_github_token.get()
        or fallback_token
        or os.getenv("GITHUB_TOKEN", "")
    )


class GitHubClient:
    """Async GitHub REST API client with 60s token-partitioned TTL caching."""

    BASE_URL = "https://api.github.com"
    CACHE_TTL_SECONDS = 60

    def __init__(self, token: str | None = None):
        self.token = token
        # Cache maps cache_key -> (expiry_timestamp, response_json)
        self._cache: dict[str, tuple[float, Any]] = {}

    def _build_headers(self, active_token: str) -> dict[str, str]:
        headers = {
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if active_token:
            headers["Authorization"] = f"Bearer {active_token}"
        return headers

    def _make_cache_key(
        self, active_token: str, path: str, params: dict[str, Any] | None
    ) -> str:
        token_fingerprint = hashlib.sha256(active_token.encode()).hexdigest()[:12]
        sorted_params = tuple(sorted((params or {}).items()))
        return f"{token_fingerprint}:{path}:{sorted_params}"

    def clear_cache(self) -> None:
        """Clear all cached GET entries."""
        self._cache.clear()

    async def get(
        self, path: str, params: dict[str, Any] | None = None, use_cache: bool = True
    ) -> Any:
        """Perform an authenticated GitHub GET request with 60s TTL caching."""
        active_token = get_active_github_token(self.token)
        cache_key = self._make_cache_key(active_token, path, params)
        now = time.monotonic()

        if use_cache and cache_key in self._cache:
            expires_at, cached_data = self._cache[cache_key]
            if now < expires_at:
                return cached_data
            del self._cache[cache_key]

        url = path if path.startswith("http") else f"{self.BASE_URL}{path}"
        headers = self._build_headers(active_token)

        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.get(url, headers=headers, params=params)
            response.raise_for_status()
            data = response.json()

        if use_cache:
            self._cache[cache_key] = (now + self.CACHE_TTL_SECONDS, data)

        return data

    async def post(self, path: str, payload: dict[str, Any]) -> Any:
        """Perform an authenticated GitHub POST request (never cached)."""
        active_token = get_active_github_token(self.token)
        url = path if path.startswith("http") else f"{self.BASE_URL}{path}"
        headers = self._build_headers(active_token)

        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.post(url, headers=headers, json=payload)
            response.raise_for_status()
            # Invalidate cached GET reads after a write mutation
            self.clear_cache()
            return response.json()
import base64
import httpx
from typing import Any, Dict, Optional

GITHUB_API_BASE = "https://api.github.com"


def _build_github_headers(token: Optional[str] = None) -> Dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


async def fetch_repo_file(
    owner: str,
    repo: str,
    file_path: str,
    ref: Optional[str] = None,
    token: Optional[str] = None,
) -> Dict[str, Any]:
    clean_path = file_path.lstrip("/")
    blocked_names = (".env", ".pem", ".key", "id_rsa")
    if ".." in clean_path or any(name in clean_path.lower() for name in blocked_names):
        return {"error": f"Access to '{clean_path}' is blocked for security."}

    url = f"{GITHUB_API_BASE}/repos/{owner}/{repo}/contents/{clean_path}"
    params = {"ref": ref} if ref else {}

    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(url, headers=_build_github_headers(token), params=params)

    rate_info = {
        "remaining": resp.headers.get("X-RateLimit-Remaining"),
        "reset": resp.headers.get("X-RateLimit-Reset"),
    }

    if resp.status_code == 404:
        return {
            "error": f"File or folder '{clean_path}' not found in {owner}/{repo}.",
            "rate_limit": rate_info,
        }
    if resp.status_code == 403 and rate_info["remaining"] == "0":
        return {
            "error": "GitHub API rate limit reached. Add your own token in the header or try again later.",
            "rate_limit": rate_info,
        }
    if resp.status_code != 200:
        return {
            "error": f"GitHub API returned HTTP {resp.status_code}.",
            "rate_limit": rate_info,
        }

    data = resp.json()

    # If the user asked for a folder path, return the list of files inside it
    if isinstance(data, list):
        return {
            "type": "directory",
            "path": clean_path,
            "entries": [
                {"name": item["name"], "type": item["type"], "path": item["path"]}
                for item in data
            ],
            "rate_limit": rate_info,
        }

    # Skip binary or oversized files
    if data.get("encoding") != "base64" or not data.get("content"):
        return {
            "error": "File is binary or too large to display inline.",
            "html_url": data.get("html_url"),
        }

    raw_bytes = base64.b64decode(data["content"])
    text = raw_bytes.decode("utf-8", errors="replace")
    lines = text.splitlines()
    truncated = len(lines) > 500
    preview = "\n".join(lines[:500])

    return {
        "type": "file",
        "path": data.get("path", clean_path),
        "size": data.get("size"),
        "html_url": data.get("html_url"),
        "truncated": truncated,
        "total_lines": len(lines),
        "content": preview,
        "rate_limit": rate_info,
    }