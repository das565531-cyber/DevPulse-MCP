from unittest.mock import AsyncMock, MagicMock, patch
import pytest

from src.api import WRITE_TOOLS
from src.github_client import (
    GitHubClient,
    get_active_github_token,
    reset_request_github_token,
    set_request_github_token,
)
from src.server import (
    NOTES_DIR,
    _safe_note_path,
    github_create_issue,
    notes_write_file,
)


# 1. Security Test: Directory Traversal Sandbox
def test_safe_note_path_allows_valid_relative_file():
    resolved = _safe_note_path("sprint_plan.md")
    assert resolved.parent == NOTES_DIR.resolve()
    assert resolved.name == "sprint_plan.md"


@pytest.mark.parametrize(
    "malicious_path",
    [
        "../.env",
        "../../src/server.py",
        "/etc/passwd",
        "..\\..\\windows\\win.ini",
    ],
)
def test_safe_note_path_blocks_traversal(malicious_path: str):
    with pytest.raises(ValueError):
        _safe_note_path(malicious_path)


# 2. Safety Gate Test: Human-in-the-Loop Write Confirmation
@pytest.mark.asyncio
async def test_notes_write_requires_confirmation():
    result = await notes_write_file(
        filename="unit_test_note.md",
        content="Should not write without approval",
        confirm=False,
    )
    assert result["status"] == "confirmation_required"
    assert result["tool"] == "notes_write_file"
    assert not (NOTES_DIR / "unit_test_note.md").exists()


@pytest.mark.asyncio
async def test_github_create_issue_requires_confirmation():
    result = await github_create_issue(
        repo="DevPulse-MCP",
        title="Test issue",
        body="Body text",
        confirm=False,
    )
    assert result["status"] == "confirmation_required"
    assert result["tool"] == "github_create_issue"


# 3. Governance Test: Write Tools Registry Consistency
def test_write_tools_set_contains_all_mutating_tools():
    assert "github_create_issue" in WRITE_TOOLS
    assert "notes_write_file" in WRITE_TOOLS
    assert "github_list_repos" not in WRITE_TOOLS


# 4. Performance Test: 60-Second TTL Cache Hit/Miss Behavior
@pytest.mark.asyncio
async def test_github_client_ttl_cache_avoids_duplicate_http_calls():
    client = GitHubClient(token="dummy_test_token")

    mock_response = MagicMock()
    mock_response.status_code = 200
    mock_response.json.return_value = [{"name": "DevPulse-MCP"}]
    mock_response.raise_for_status = MagicMock()

    with patch("httpx.AsyncClient.get", new_callable=AsyncMock) as mock_get:
        mock_get.return_value = mock_response

        first = await client.get("/user/repos")
        second = await client.get("/user/repos")

        assert first == [{"name": "DevPulse-MCP"}]
        assert second == [{"name": "DevPulse-MCP"}]
        assert mock_get.call_count == 1


# 5. Multi-User Isolation Test: ContextVar Override & Partitioned Cache
def test_contextvar_github_token_override_and_cleanup():
    assert get_active_github_token("server_default_tok") == "server_default_tok"

    handle = set_request_github_token("visitor_ghp_12345")
    try:
        assert get_active_github_token("server_default_tok") == "visitor_ghp_12345"
    finally:
        reset_request_github_token(handle)

    assert get_active_github_token("server_default_tok") == "server_default_tok"