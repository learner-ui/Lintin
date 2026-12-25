from __future__ import annotations

import ast
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]


def _route_paths(path: Path) -> list[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    paths: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for decorator in node.decorator_list:
            if not isinstance(decorator, ast.Call) or not isinstance(decorator.func, ast.Attribute):
                continue
            if decorator.func.attr not in {"get", "post", "put", "patch", "delete"}:
                continue
            if decorator.args and isinstance(decorator.args[0], ast.Constant):
                value = decorator.args[0].value
                if isinstance(value, str):
                    paths.append(value)
    return paths


def test_legacy_web_api_no_longer_owns_ai_routes() -> None:
    paths = _route_paths(PROJECT_ROOT / "src/podcast_news_lab/web_api.py")

    assert not any(path.startswith("/api/ai/") for path in paths)


def test_web_api_is_compatibility_surface_only() -> None:
    path = PROJECT_ROOT / "src/podcast_news_lab/web_api.py"
    source = path.read_text(encoding="utf-8")

    assert _route_paths(path) == []
    assert "FastAPI(" not in source
    assert "include_router" not in source
    assert "sqlite3.connect" not in source
    assert "subprocess." not in source


def test_application_factory_does_not_own_episode_sql_or_job_recovery() -> None:
    path = PROJECT_ROOT / "src/podcast_news_lab/api/app.py"
    source = path.read_text(encoding="utf-8")

    assert "UPDATE processing_jobs" not in source
    assert "SELECT * FROM episodes" not in source
    assert "SELECT * FROM artifacts" not in source
    assert "SELECT * FROM ai_runs" not in source
    assert "connection.execute" not in source


def test_ai_http_boundaries_are_thin_and_complete() -> None:
    provider_api = PROJECT_ROOT / "src/podcast_news_lab/ai/provider_api.py"
    run_api = PROJECT_ROOT / "src/podcast_news_lab/ai/run_api.py"

    assert _route_paths(provider_api) == [
        "/api/ai/settings",
        "/api/ai/settings",
        "/api/ai/providers",
        "/api/ai/providers",
        "/api/ai/providers/{provider_id}",
        "/api/ai/providers/{provider_id}/activate",
        "/api/ai/models",
        "/api/ai/models/preview",
        "/api/ai/providers/{provider_id}",
        "/api/ai/test",
    ]
    assert _route_paths(run_api) == ["/api/ai/runs", "/api/ai/runs/{run_id}"]

    for path in (provider_api, run_api):
        source = path.read_text(encoding="utf-8")
        assert "sqlite3.connect" not in source
        assert "subprocess." not in source
