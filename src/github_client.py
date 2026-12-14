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