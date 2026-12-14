import os
import time
import httpx
from typing import Any, Dict, Optional, Tuple
from dotenv import load_dotenv

load_dotenv()

GITHUB_API_BASE = "https://api.github.com"
TOKEN = os.getenv("GITHUB_TOKEN")

# Simple in-memory TTL cache: {cache_key: (expiry_timestamp, response_data)}
_CACHE: Dict[str, Tuple[float, Any]] = {}
CACHE_TTL_SECONDS = 60


class GitHubAPIError(Exception):
    """Custom exception for clean, readable MCP error reporting."""
    pass


async def github_request(
    endpoint: str,
    method: str = "GET",
    params: Optional[Dict[str, Any]] = None,
    json_data: Optional[Dict[str, Any]] = None,
    use_cache: bool = True,
) -> Any:
    if not TOKEN:
        raise GitHubAPIError("GITHUB_TOKEN is missing in your .env file.")

    cache_key = f"{method}:{endpoint}:{str(params)}"
    if method == "GET" and use_cache and cache_key in _CACHE:
        expires_at, cached_data = _CACHE[cache_key]
        if time.time() < expires_at:
            return cached_data

    headers = {
        "Authorization": f"Bearer {TOKEN}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "devpulse-mcp/1.0",
    }

    async with httpx.AsyncClient(timeout=15.0) as client:
        try:
            response = await client.request(
                method=method,
                url=f"{GITHUB_API_BASE}{endpoint}",
                headers=headers,
                params=params,
                json=json_data,
            )
            response.raise_for_status()
            data = response.json()

            if method == "GET" and use_cache:
                _CACHE[cache_key] = (time.time() + CACHE_TTL_SECONDS, data)

            return data

        except httpx.HTTPStatusError as e:
            status = e.response.status_code
            if status == 401:
                raise GitHubAPIError("Authentication failed (401): Check your GITHUB_TOKEN.")
            elif status == 403:
                raise GitHubAPIError("Access forbidden or GitHub rate limit exceeded (403).")
            elif status == 404:
                raise GitHubAPIError(f"Repository or resource not found at '{endpoint}' (404).")
            raise GitHubAPIError(f"GitHub API error ({status}): {e.response.text}")
        except httpx.TimeoutException:
            raise GitHubAPIError("GitHub API request timed out after 15 seconds.")
        except httpx.RequestError as e:
            raise GitHubAPIError(f"Network error connecting to GitHub: {str(e)}")