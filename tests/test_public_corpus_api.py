from __future__ import annotations

import httpx
import respx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from podcast_news_lab.config import AppConfig, DownloadConfig, StorageConfig
from podcast_news_lab.db import Database
from podcast_news_lab.search.public_corpus_api import create_public_corpus_router


def _feed() -> bytes:
    return b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Managed Public Feed</title>
<item><title>Cataloged episode</title><guid>managed-one</guid>
<pubDate>Fri, 14 Aug 2026 08:00:00 +0800</pubDate>
<enclosure url="https://public.example/one.mp3" type="audio/mpeg"/>
</item></channel></rss>"""


def _client(tmp_path) -> tuple[TestClient, Database]:
    data_root = tmp_path / "data"
    database = Database(data_root / "library.sqlite3")
    database.migrate()
    config = AppConfig(
        download=DownloadConfig(attempts=1, minimum_free_gib=0),
        storage=StorageConfig(root=data_root, database=database.path),
    )
    app = FastAPI()
    app.include_router(create_public_corpus_router(database, config))
    return TestClient(app), database


def test_feed_management_reads_registers_and_toggles_without_network(tmp_path) -> None:
    client, database = _client(tmp_path)

    assert client.get("/api/public-corpus/feeds").json() == []
    registered = client.post(
        "/api/public-corpus/feeds",
        json={"source_url": "https://public.example/feed.xml"},
    )
    assert registered.status_code == 201
    source = registered.json()
    assert source["status"] == "IDLE"
    assert source["podcast_id"] is None
    assert source["last_checked_at"] is None

    disabled = client.patch(
        f"/api/public-corpus/feeds/{source['id']}", json={"enabled": False}
    )
    assert disabled.status_code == 200
    assert disabled.json()["enabled"] is False
    listed = client.get("/api/public-corpus/feeds")
    assert listed.status_code == 200
    assert [item["id"] for item in listed.json()] == [source["id"]]
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM podcasts").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM artifacts").fetchone()[0] == 0


@respx.mock
def test_explicit_feed_sync_is_metadata_only_and_uses_304_on_next_refresh(
    tmp_path,
) -> None:
    requests: list[httpx.Request] = []

    def response(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if len(requests) == 1:
            return httpx.Response(
                200,
                content=_feed(),
                headers={"ETag": '"managed-v1"'},
                request=request,
            )
        return httpx.Response(304, request=request)

    respx.get("https://public.example/feed.xml").mock(side_effect=response)
    client, database = _client(tmp_path)
    source = client.post(
        "/api/public-corpus/feeds",
        json={"source_url": "https://public.example/feed.xml"},
    ).json()

    first = client.post(
        f"/api/public-corpus/feeds/{source['id']}/sync",
        json={"metadata_limit": 10},
    )
    second = client.post(
        f"/api/public-corpus/feeds/{source['id']}/sync",
        json={"metadata_limit": 10},
    )

    assert first.status_code == 200
    assert first.json()["result"] == "UPDATED"
    assert first.json()["source"]["last_http_status"] == 200
    assert second.status_code == 200
    assert second.json()["result"] == "NOT_MODIFIED"
    assert second.json()["source"]["last_http_status"] == 304
    assert requests[1].headers["if-none-match"] == '"managed-v1"'
    with database.connect() as connection:
        membership = connection.execute(
            """
            SELECT processing_policy, processing_status
            FROM corpus_episode_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            WHERE corpus.slug='public'
            """
        ).fetchone()
        assert connection.execute("SELECT COUNT(*) FROM selection_snapshots").fetchone()[0] == 1
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM artifacts").fetchone()[0] == 0
    assert tuple(membership) == ("metadata_only", "CATALOGED")


@respx.mock
def test_due_sync_is_explicit_and_disabled_source_never_requests(tmp_path) -> None:
    client, database = _client(tmp_path)
    active = client.post(
        "/api/public-corpus/feeds",
        json={"source_url": "https://active.example/feed.xml"},
    ).json()
    disabled = client.post(
        "/api/public-corpus/feeds",
        json={"source_url": "https://disabled.example/feed.xml"},
    ).json()
    client.patch(
        f"/api/public-corpus/feeds/{disabled['id']}", json={"enabled": False}
    )
    active_route = respx.get("https://active.example/feed.xml").mock(
        return_value=httpx.Response(200, content=_feed())
    )
    disabled_route = respx.get("https://disabled.example/feed.xml").mock(
        return_value=httpx.Response(200, content=_feed())
    )

    response = client.post(
        "/api/public-corpus/feeds/sync-due",
        json={"metadata_limit": 10, "source_limit": 10},
    )

    assert response.status_code == 200
    assert response.json()["count"] == 1
    assert response.json()["results"][0]["source"]["id"] == active["id"]
    assert active_route.called
    assert not disabled_route.called
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM artifacts").fetchone()[0] == 0


def test_public_feed_management_rejects_unsafe_or_missing_sources(tmp_path) -> None:
    client, _ = _client(tmp_path)

    unsafe = client.post(
        "/api/public-corpus/feeds", json={"source_url": "file:///tmp/feed.xml"}
    )
    missing_sync = client.post(
        "/api/public-corpus/feeds/999/sync", json={"metadata_limit": 10}
    )
    missing_patch = client.patch(
        "/api/public-corpus/feeds/999", json={"enabled": False}
    )

    assert unsafe.status_code == 400
    assert missing_sync.status_code == 404
    assert missing_patch.status_code == 404
