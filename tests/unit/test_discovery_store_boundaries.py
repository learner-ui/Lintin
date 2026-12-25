from __future__ import annotations

import ast
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DISCOVERY_ROOT = PROJECT_ROOT / "src/podcast_news_lab/discovery"


def _defined_names(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    return {
        node.name
        for node in ast.walk(tree)
        if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef))
    }


def test_discovery_facade_is_assembly_only() -> None:
    path = DISCOVERY_ROOT / "store.py"
    source = path.read_text(encoding="utf-8")

    assert _defined_names(path) == {
        "SQLiteDiscoveryStore",
        "__init__",
        "replace_popular_podcast_snapshot",
        "home",
        "popular_podcasts",
        "popular_episodes",
        "latest_episodes",
        "podcast_episodes",
        "replace_editorial_collection",
        "editorial_collections",
        "editorial_collection",
    }
    assert "SELECT " not in source
    assert "INSERT " not in source
    assert "sqlite3.connect" not in source


def test_discovery_persistence_owners_do_not_cross_domains() -> None:
    snapshot_source = (DISCOVERY_ROOT / "snapshot_store.py").read_text(encoding="utf-8")
    collection_source = (DISCOVERY_ROOT / "collection_store.py").read_text(encoding="utf-8")
    query_source = (DISCOVERY_ROOT / "query_store.py").read_text(encoding="utf-8")

    assert "replace_popular_podcast_snapshot" in snapshot_source
    assert "discovery_collections" not in snapshot_source
    assert "replace_editorial_collection" in collection_source
    assert "discovery_snapshots" not in collection_source
    assert "popular_podcasts" in query_source
    assert "replace_popular_podcast_snapshot" not in query_source
    assert "replace_editorial_collection" not in query_source
