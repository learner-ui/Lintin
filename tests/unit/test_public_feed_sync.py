from __future__ import annotations

import httpx
import respx

from podcast_news_lab.config import AppConfig, DownloadConfig, StorageConfig
from podcast_news_lab.db import Database
from podcast_news_lab.pipelines.public_feed_sync import (
    PublicFeedSyncPolicy,
    PublicFeedSyncService,
)


def _feed() -> bytes:
    return b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Scheduled Public Feed</title>
<item><title>Metadata only episode</title><guid>metadata-only-one</guid>
<pubDate>Fri, 14 Aug 2026 08:00:00 +0800</pubDate>
<enclosure url="https://public.example/one.mp3" type="audio/mpeg"/>
</item></channel></rss>"""


def _service(tmp_path) -> tuple[PublicFeedSyncService, Database]:
    data_root = tmp_path / "data"
    database = Database(data_root / "library.sqlite3")
    database.migrate()
    config = AppConfig(
        download=DownloadConfig(attempts=1, minimum_free_gib=0),
        storage=StorageConfig(root=data_root, database=database.path),
    )
    return (
        PublicFeedSyncService(
            database,
            config,
            policy=PublicFeedSyncPolicy(
                refresh_interval_seconds=3600,
                retry_delay_seconds=0,
            ),
        ),
        database,
    )


@respx.mock
def test_metadata_sync_uses_conditional_headers_and_304_does_not_duplicate_catalog(
    tmp_path,
) -> None:
    calls = 0

    def response(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            assert "if-none-match" not in request.headers
            return httpx.Response(
                200,
                content=_feed(),
                headers={
                    "ETag": '"feed-v1"',
                    "Last-Modified": "Fri, 14 Aug 2026 00:00:00 GMT",
                },
                request=request,
            )
        assert request.headers["if-none-match"] == '"feed-v1"'
        assert (
            request.headers["if-modified-since"]
            == "Fri, 14 Aug 2026 00:00:00 GMT"
        )
        return httpx.Response(304, request=request)

    respx.get("https://public.example/feed.xml").mock(side_effect=response)
    service, database = _service(tmp_path)
    source = service.register("https://public.example/feed.xml")

    first = service.sync(source.id, metadata_limit=10, force=True)
    second = service.sync(source.id, metadata_limit=10, force=True)

    assert first.result == "UPDATED"
    assert first.catalog is not None
    assert first.source.etag == '"feed-v1"'
    assert second.result == "NOT_MODIFIED"
    assert second.catalog == first.catalog
    assert second.source.last_http_status == 304
    assert second.source.not_modified_count == 1
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM podcasts").fetchone()[0] == 1
        assert connection.execute("SELECT COUNT(*) FROM episodes").fetchone()[0] == 1
        assert (
            connection.execute("SELECT COUNT(*) FROM selection_snapshots").fetchone()[0]
            == 1
        )
        membership = connection.execute(
            """
            SELECT processing_policy, processing_status
            FROM corpus_episode_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            WHERE corpus.slug='public'
            """
        ).fetchone()
        jobs = connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0]
        artifacts = connection.execute("SELECT COUNT(*) FROM artifacts").fetchone()[0]
    assert tuple(membership) == ("metadata_only", "CATALOGED")
    assert jobs == 0
    assert artifacts == 0


@respx.mock
def test_due_sync_is_explicit_and_isolates_initial_feed_failure(tmp_path) -> None:
    service, database = _service(tmp_path)
    good = service.register("https://good.example/feed.xml")
    bad = service.register("https://bad.example/feed.xml")
    disabled = service.register("https://disabled.example/feed.xml")
    service.store.set_enabled(disabled.id, enabled=False)
    respx.get("https://good.example/feed.xml").mock(
        return_value=httpx.Response(200, content=_feed())
    )
    respx.get("https://bad.example/feed.xml").mock(
        return_value=httpx.Response(503)
    )

    outcomes = service.sync_due(
        metadata_limit=10,
        source_limit=10,
        lease_owner="explicit-test-scheduler",
    )

    assert [outcome.source.id for outcome in outcomes] == [good.id, bad.id]
    assert [outcome.result for outcome in outcomes] == ["UPDATED", "FAILED"]
    assert outcomes[1].source.podcast_id is None
    assert outcomes[1].source.last_http_status == 503
    assert outcomes[1].source.consecutive_failures == 1
    assert service.store.get(disabled.id).status == "IDLE"  # type: ignore[union-attr]
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM artifacts").fetchone()[0] == 0


def test_registration_rejects_non_http_non_apple_sources(tmp_path) -> None:
    service, _ = _service(tmp_path)

    for value in ("", "file:///tmp/feed.xml", "ftp://example.com/feed.xml"):
        try:
            service.register(value)
        except ValueError:
            pass
        else:
            raise AssertionError(f"unsafe feed source was accepted: {value}")

    numeric = service.register("123456789")
    assert numeric.source_url == "123456789"
    assert numeric.last_checked_at is None
