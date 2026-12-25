from __future__ import annotations

import logging
from datetime import UTC, datetime

import httpx

from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database
from podcast_news_lab.discovery.apple import AppleChartPodcast, ApplePodcastChart, parse_chart
from podcast_news_lab.discovery.podcast_index import (
    PodcastIndexChart,
    PodcastIndexPodcast,
)
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore
from podcast_news_lab.discovery.sync import (
    DISCOVERY_FEED_ATTEMPTS,
    DISCOVERY_FEED_TIMEOUT_SECONDS,
    sync_apple_discovery,
    sync_apple_regions,
    sync_podcast_index_discovery,
)
from podcast_news_lab.feeds.apple import AppleResolution
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord


class FakeChartsClient:
    def fetch_top_podcasts(self, *, storefront: str, limit: int) -> ApplePodcastChart:
        assert storefront == "us"
        assert limit == 2
        return ApplePodcastChart(
            storefront="us",
            source_url="https://rss.marketingtools.apple.com/test.json",
            updated_at="2026-08-14T00:00:00Z",
            podcasts=(
                AppleChartPodcast(
                    external_id="100",
                    title="Technology One",
                    author="Author",
                    image_url="https://is1-ssl.mzstatic.com/fixture-cover.jpg",
                    external_url=None,
                    categories=("Technology",),
                ),
                AppleChartPodcast(
                    external_id="200",
                    title="Broken Feed",
                    author=None,
                    image_url=None,
                    external_url=None,
                    categories=("News",),
                ),
            ),
        )


def test_parse_apple_chart_keeps_rank_order_and_categories() -> None:
    chart = parse_chart(
        {
            "feed": {
                "updated": "2026-08-14T00:00:00Z",
                "results": [
                    {
                        "kind": "podcasts",
                        "id": "100",
                        "name": "Technology One",
                        "artistName": "Author",
                        "genres": [{"name": "Technology"}, {"name": "News"}],
                    }
                ],
            }
        },
        storefront="us",
        source_url="https://rss.marketingtools.apple.com/test.json",
    )

    assert chart.podcasts[0].external_id == "100"
    assert chart.podcasts[0].categories == ("Technology", "News")


def test_sync_apple_discovery_stores_public_metadata_without_processing_jobs(tmp_path) -> None:
    config = AppConfig()
    config.storage.root = tmp_path / "data"
    config.storage.database = tmp_path / "library.sqlite3"
    database = Database(config.storage.database)
    database.migrate()

    def resolver(value: str, timeout: float) -> AppleResolution:
        assert timeout > 0
        if value == "200":
            raise httpx.ConnectError("feed unavailable")
        return AppleResolution(
            collection_id=value,
            feed_url=f"https://example.com/{value}.xml",
            title="Technology One",
            author="Author",
            resolved_at=datetime.now(UTC),
            raw_json="{}",
        )

    def feed_fetcher(url: str, **kwargs) -> FeedResult:
        assert kwargs["requested_count"] == 3
        return FeedResult(
            podcast=PodcastRecord(
                apple_collection_id="100",
                title="Technology One",
                author="Author",
                feed_url=url,
                resolved_at=datetime.now(UTC),
            ),
            episodes=[
                EpisodeRecord(
                    episode_key="one",
                    title="Public episode",
                    published_at=datetime.now(UTC),
                    enclosure_url="https://example.com/one.mp3",
                    rss_item_hash="hash-one",
                )
            ],
            requested_count=3,
            available_count=1,
        )

    outcome = sync_apple_discovery(
        config=config,
        database=database,
        logger=logging.getLogger("test"),
        storefront="us",
        limit=2,
        episodes_per_podcast=3,
        charts_client=FakeChartsClient(),
        resolver=resolver,
        feed_fetcher=feed_fetcher,
    )

    assert len(outcome.podcast_ids) == 1
    assert outcome.episode_count == 1
    assert [failure.external_id for failure in outcome.failures] == ["200"]
    with database.connect() as connection:
        artwork = connection.execute(
            "SELECT image_url FROM podcasts WHERE id=?", (outcome.podcast_ids[0],)
        ).fetchone()[0]
        assert artwork == "https://is1-ssl.mzstatic.com/fixture-cover.jpg"
        public_podcasts = connection.execute(
            """
            SELECT COUNT(*)
            FROM corpus_podcast_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            WHERE corpus.slug='public'
            """
        ).fetchone()[0]
        jobs = connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0]
        ranking = connection.execute(
            """
            SELECT ranking.position, ranking.categories_json
            FROM discovery_podcast_rankings ranking
            WHERE ranking.snapshot_id=?
            """,
            (outcome.snapshot_id,),
        ).fetchone()
        failure = connection.execute(
            """
            SELECT external_id, title, error_message
            FROM discovery_snapshot_failures WHERE snapshot_id=?
            """,
            (outcome.snapshot_id,),
        ).fetchone()
    assert public_podcasts == 1
    assert jobs == 0
    assert ranking[0] == 1
    assert "Technology" in ranking[1]
    assert failure[0] == "200"
    assert failure[1] == "Broken Feed"
    assert "feed unavailable" in failure[2]


def test_sync_podcast_index_stores_direct_feeds_scores_and_isolates_failure(tmp_path) -> None:
    config = AppConfig()
    config.storage.root = tmp_path / "data"
    config.storage.database = tmp_path / "library.sqlite3"
    database = Database(config.storage.database)
    database.migrate()

    class FakePodcastIndexClient:
        def fetch_trending(self, *, limit, languages, category):
            assert limit == 2
            assert languages == ("zh", "zh-cn")
            assert category == "Technology"
            return PodcastIndexChart(
                scope="zh,zh-cn",
                source_url="https://api.podcastindex.org/api/1.0/podcasts/trending?max=2",
                podcasts=(
                    PodcastIndexPodcast(
                        external_id="501",
                        title="中文科技播客",
                        author="主播",
                        image_url=None,
                        feed_url="https://example.com/zh.xml",
                        language="zh-cn",
                        categories=("Technology",),
                        trend_score=18.5,
                    ),
                    PodcastIndexPodcast(
                        external_id="502",
                        title="失效播客",
                        author=None,
                        image_url=None,
                        feed_url="https://example.com/broken.xml",
                        language="zh",
                        categories=("News",),
                        trend_score=7.0,
                    ),
                ),
            )

    def feed_fetcher(url: str, **kwargs) -> FeedResult:
        assert kwargs["requested_count"] == 3
        if url.endswith("broken.xml"):
            raise httpx.ConnectError("feed unavailable")
        return FeedResult(
            podcast=PodcastRecord(
                title="中文科技播客",
                author="主播",
                feed_url=url,
                resolved_at=datetime.now(UTC),
            ),
            episodes=[
                EpisodeRecord(
                    episode_key="pi-one",
                    title="Podcast Index 单集",
                    published_at=datetime.now(UTC),
                    enclosure_url="https://example.com/pi-one.mp3",
                    rss_item_hash="hash-pi-one",
                )
            ],
            requested_count=3,
            available_count=1,
        )

    outcome = sync_podcast_index_discovery(
        config=config,
        database=database,
        logger=logging.getLogger("test"),
        scope="zh",
        languages=("zh", "zh-cn"),
        category="Technology",
        limit=2,
        episodes_per_podcast=3,
        podcast_index_client=FakePodcastIndexClient(),
        feed_fetcher=feed_fetcher,
    )

    assert outcome.storefront == "zh"
    assert outcome.episode_count == 1
    assert [failure.external_id for failure in outcome.failures] == ["502"]
    with database.connect() as connection:
        snapshot = connection.execute(
            "SELECT provider, storefront, failure_count FROM discovery_snapshots WHERE id=?",
            (outcome.snapshot_id,),
        ).fetchone()
        ranking = connection.execute(
            "SELECT position, provider_score FROM discovery_podcast_rankings WHERE snapshot_id=?",
            (outcome.snapshot_id,),
        ).fetchone()
        membership = connection.execute(
            """
            SELECT discovery_source, processing_policy
            FROM corpus_episode_memberships
            WHERE episode_id=(SELECT MIN(id) FROM episodes)
            """
        ).fetchone()
    assert tuple(snapshot) == ("podcast-index", "zh", 1)
    assert tuple(ranking) == (1, 18.5)
    assert tuple(membership) == ("podcast-index-trending", "metadata_only")
    public_podcasts = SQLiteDiscoveryStore(database).popular_podcasts(
        limit=10,
        storefront="zh",
    )
    assert [podcast.source_provider for podcast in public_podcasts] == ["podcast-index"]
    assert [podcast.source_score for podcast in public_podcasts] == [18.5]


def test_sync_preserves_external_rank_when_an_earlier_feed_fails(tmp_path) -> None:
    config = AppConfig()
    config.storage.root = tmp_path / "data"
    config.storage.database = tmp_path / "library.sqlite3"
    database = Database(config.storage.database)
    database.migrate()

    class FirstFeedFails(FakeChartsClient):
        def fetch_top_podcasts(self, *, storefront: str, limit: int) -> ApplePodcastChart:
            chart = super().fetch_top_podcasts(storefront=storefront, limit=limit)
            return ApplePodcastChart(
                storefront=chart.storefront,
                source_url=chart.source_url,
                updated_at=chart.updated_at,
                podcasts=tuple(reversed(chart.podcasts)),
            )

    def resolver(value: str, timeout: float) -> AppleResolution:
        if value == "200":
            raise httpx.ConnectError("feed unavailable")
        return AppleResolution(
            collection_id=value,
            feed_url=f"https://example.com/{value}.xml",
            title="Technology One",
            author="Author",
            resolved_at=datetime.now(UTC),
            raw_json="{}",
        )

    def feed_fetcher(url: str, **kwargs) -> FeedResult:
        return FeedResult(
            podcast=PodcastRecord(
                apple_collection_id="100",
                title="Technology One",
                author="Author",
                feed_url=url,
                resolved_at=datetime.now(UTC),
            ),
            episodes=[
                EpisodeRecord(
                    episode_key="one",
                    title="Public episode",
                    published_at=datetime.now(UTC),
                    enclosure_url="https://example.com/one.mp3",
                    rss_item_hash="hash-one",
                )
            ],
            requested_count=3,
            available_count=1,
        )

    outcome = sync_apple_discovery(
        config=config,
        database=database,
        logger=logging.getLogger("test"),
        storefront="us",
        limit=2,
        episodes_per_podcast=3,
        charts_client=FirstFeedFails(),
        resolver=resolver,
        feed_fetcher=feed_fetcher,
    )

    with database.connect() as connection:
        ranking = connection.execute(
            "SELECT position FROM discovery_podcast_rankings WHERE snapshot_id=?",
            (outcome.snapshot_id,),
        ).fetchone()

    assert ranking[0] == 2


def test_regional_sync_isolates_storefront_failure_and_reuses_duplicate_feed(tmp_path) -> None:
    config = AppConfig()
    config.storage.root = tmp_path / "data"
    config.storage.database = tmp_path / "library.sqlite3"
    database = Database(config.storage.database)
    database.migrate()

    class RegionalChartsClient:
        def fetch_top_podcasts(
            self, *, storefront: str, limit: int
        ) -> ApplePodcastChart:
            assert limit == 1
            if storefront == "tw":
                raise httpx.ConnectError("chart unavailable")
            external_id = "200" if storefront == "hk" else "100"
            return ApplePodcastChart(
                storefront=storefront,
                source_url=f"https://rss.marketingtools.apple.com/{storefront}.json",
                updated_at="2026-08-14T00:00:00Z",
                podcasts=(
                    AppleChartPodcast(
                        external_id=external_id,
                        title="Shared Podcast",
                        author="Author",
                        image_url=None,
                        external_url=None,
                        categories=("Technology",),
                    ),
                ),
            )

    resolver_calls: list[str] = []
    feed_calls: list[str] = []
    sleeps: list[float] = []

    def resolver(value: str, timeout: float) -> AppleResolution:
        resolver_calls.append(value)
        return AppleResolution(
            collection_id=value,
            feed_url=f"https://example.com/{value}.xml",
            title="Shared Podcast",
            author="Author",
            resolved_at=datetime.now(UTC),
            raw_json="{}",
        )

    def feed_fetcher(url: str, **kwargs) -> FeedResult:
        feed_calls.append(url)
        return FeedResult(
            podcast=PodcastRecord(
                apple_collection_id=url.rsplit("/", 1)[-1].removesuffix(".xml"),
                title="Shared Podcast",
                author="Author",
                feed_url=url,
                resolved_at=datetime.now(UTC),
            ),
            episodes=[
                EpisodeRecord(
                    episode_key="shared",
                    title="Shared episode",
                    published_at=datetime.now(UTC),
                    enclosure_url="https://example.com/shared.mp3",
                    rss_item_hash="hash-shared",
                )
            ],
            requested_count=1,
            available_count=1,
        )

    outcome = sync_apple_regions(
        config=config,
        database=database,
        logger=logging.getLogger("test"),
        storefronts=("cn", "hk", "tw", "us", "cn"),
        limit=1,
        episodes_per_podcast=1,
        charts_client=RegionalChartsClient(),
        resolver=resolver,
        feed_fetcher=feed_fetcher,
        lookup_interval_seconds=3.1,
        clock=lambda: 10.0,
        sleep_fn=sleeps.append,
    )

    assert [item.storefront for item in outcome.outcomes] == ["cn", "hk", "us"]
    assert [(item.storefront, item.error) for item in outcome.failures] == [
        ("tw", "chart unavailable")
    ]
    assert resolver_calls == ["100", "200"]
    assert feed_calls == [
        "https://example.com/100.xml",
        "https://example.com/200.xml",
    ]
    assert sleeps == [3.1]
    with database.connect() as connection:
        snapshots = connection.execute(
            "SELECT storefront FROM discovery_snapshots ORDER BY id"
        ).fetchall()
        ranking_count = connection.execute(
            "SELECT COUNT(*) FROM discovery_podcast_rankings"
        ).fetchone()[0]
        public_podcast_count = connection.execute(
            """
            SELECT COUNT(DISTINCT membership.podcast_id)
            FROM corpus_podcast_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            WHERE corpus.slug='public'
            """
        ).fetchone()[0]
    assert [row[0] for row in snapshots] == ["cn", "hk", "us"]
    assert ranking_count == 3
    assert public_podcast_count == 2


def test_chart_feeds_are_fetched_briefly_and_a_dead_feed_fails_once(tmp_path) -> None:
    # 2026-10-28: on the server a DNS-poisoned feed took 120 s x 4 attempts in every
    # storefront that listed it, so the refresh never finished.
    config = AppConfig()
    config.storage.root = tmp_path / "data"
    config.storage.database = tmp_path / "library.sqlite3"
    database = Database(config.storage.database)
    database.migrate()

    class ChartsClient:
        def fetch_top_podcasts(self, *, storefront: str, limit: int) -> ApplePodcastChart:
            podcasts = [("dead", "Blocked Host"), (storefront, "Reachable")]
            return ApplePodcastChart(
                storefront=storefront,
                source_url=f"https://rss.marketingtools.apple.com/{storefront}.json",
                updated_at="2026-10-28T00:00:00Z",
                podcasts=tuple(
                    AppleChartPodcast(external_id=external_id, title=title, author="Author",
                                      image_url=None, external_url=None, categories=())
                    for external_id, title in podcasts
                ),
            )  # fmt: skip

    def resolver(value: str, timeout: float) -> AppleResolution:
        return AppleResolution(collection_id=value, feed_url=f"https://{value}.example.com/feed.xml",
                               title=value, author="Author", resolved_at=datetime.now(UTC),
                               raw_json="{}")  # fmt: skip

    fetches: list[tuple[str, dict]] = []

    def feed_fetcher(url: str, **kwargs) -> FeedResult:
        fetches.append((url, kwargs))
        if url.startswith("https://dead."):
            raise httpx.ConnectTimeout("no answer")
        return FeedResult(
            podcast=PodcastRecord(apple_collection_id=url, title="Reachable", author="Author",
                                  feed_url=url, resolved_at=datetime.now(UTC)),
            episodes=[EpisodeRecord(episode_key=url, title="Episode",
                                    published_at=datetime.now(UTC), enclosure_url=f"{url}.mp3",
                                    rss_item_hash=f"hash-{url}")],
            requested_count=1,
            available_count=1,
        )  # fmt: skip

    outcome = sync_apple_regions(
        config=config, database=database, logger=logging.getLogger("test"),
        storefronts=("hk", "tw"), limit=2, episodes_per_podcast=1,
        charts_client=ChartsClient(), resolver=resolver, feed_fetcher=feed_fetcher,
        lookup_interval_seconds=0,
    )  # fmt: skip

    assert [item.storefront for item in outcome.outcomes] == ["hk", "tw"]
    assert [url for url, _ in fetches] == [
        "https://dead.example.com/feed.xml",
        "https://hk.example.com/feed.xml",
        "https://tw.example.com/feed.xml",
    ], "the dead feed fails once, not again for tw"
    assert all(
        options["timeout_seconds"] <= DISCOVERY_FEED_TIMEOUT_SECONDS
        and options["attempts"] == DISCOVERY_FEED_ATTEMPTS == 2
        for _, options in fetches
    )
    assert [len(item.failures) for item in outcome.outcomes] == [1, 1]
