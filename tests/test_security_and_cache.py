from unittest.mock import AsyncMock, MagicMock, patch
import pytest

from src.api import ALL_TOOLS, WRITE_TOOLS
from src.github_client import (
    GitHubClient,
    get_active_github_token,
    reset_request_github_token,
    set_request_github_token,
)
from src.server import (
    NOTES_DIR,
    _safe_note_path,
    _safe_project_file_path,
    codebase_read_file,
    github_comment_pr,
    github_create_issue,
    notes_write_file,
)


# 1. Security Test: Notes Directory Traversal Sandbox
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


# 2. Security Test: Codebase File Reader Secret & Traversal Sandbox
@pytest.mark.parametrize(
    "blocked_path",
    [
        ".env",
        ".env.local",
        "../outside.txt",
        ".git/config",
        "venv/pyvenv.cfg",
        "node_modules/package.json",
    ],
)
def test_codebase_read_file_blocks_secrets_and_traversal(blocked_path: str):
    with pytest.raises(ValueError):
        _safe_project_file_path(blocked_path)


def test_codebase_read_file_reads_valid_repo_file():
    res = codebase_read_file("pyproject.toml")
    assert res["path"] == "pyproject.toml"
    assert "pytest" in res["content"]


# 3. Safety Gate Test: Human-in-the-Loop Write Confirmation (All 3 Write Tools)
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


@pytest.mark.asyncio
async def test_github_comment_pr_requires_confirmation():
    result = await github_comment_pr(
        repo="DevPulse-MCP",
        pr_number=1,
        comment="LGTM!",
        confirm=False,
    )
    assert result["status"] == "confirmation_required"
    assert result["tool"] == "github_comment_pr"


# 4. Governance Test: 15 Registered Tools & Write Tools Registry
def test_tool_registry_and_write_guards():
    assert len(ALL_TOOLS) == 15
    assert WRITE_TOOLS == {
        "github_create_issue",
        "github_comment_pr",
        "notes_write_file",
    }


# 5. Performance Test: 60-Second TTL Cache Hit/Miss Behavior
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


# 6. Multi-User Isolation Test: ContextVar Override & Cleanup
def test_contextvar_github_token_override_and_cleanup():
    assert get_active_github_token("server_default_tok") == "server_default_tok"

    handle = set_request_github_token("visitor_ghp_12345")
    try:
        assert get_active_github_token("server_default_tok") == "visitor_ghp_12345"
    finally:
        reset_request_github_token(handle)

    assert get_active_github_token("server_default_tok") == "server_default_tok"