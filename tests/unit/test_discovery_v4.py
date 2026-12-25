"""Popularity and For You v4 (ADR 0002)."""

from datetime import UTC, datetime, timedelta

from podcast_news_lab.discovery.contracts import DiscoveryEpisode
from podcast_news_lab.discovery.popularity import (
    SiteSignals,
    co_follow_scores,
    order_popular_episodes,
    podcast_scores,
    rerank_podcasts,
)
from podcast_news_lab.discovery.recommendations import recommend
from podcast_news_lab.discovery.snapshot_store import RankedPodcastFact

NOW = datetime(2026, 10, 26, tzinfo=UTC)
WEIGHTS = {"cn": 4, "hk": 2, "us": 2}


def fact(podcast_id, storefront, position):
    return RankedPodcastFact(
        podcast_id=podcast_id,
        provider="apple",
        storefront=storefront,
        source_position=position,
        categories=("Technology",),
        provider_score=None,
    )


def episode(episode_id, podcast_id, days_old, category="Technology"):
    return DiscoveryEpisode(
        id=episode_id,
        podcast_id=podcast_id,
        title=f"E{episode_id}",
        published_at=(NOW - timedelta(days=days_old)).isoformat(),
        description=None,
        duration_seconds=None,
        podcast_title=f"P{podcast_id}",
        podcast_image_url=None,
        episode_image_url=None,
        category=category,
        podcast_rank=None,
        processing_status="CATALOGED",
    )


def scores(facts, signals=None, latest=None):
    return podcast_scores(
        facts,
        storefront_weights=WEIGHTS,
        signals=signals or SiteSignals(),
        latest_published=latest or {},
        now=NOW,
    )


def test_multi_region_presence_and_region_weight_raise_fused_rank():
    facts = (fact(1, "cn", 1), fact(2, "cn", 3), fact(2, "us", 1), fact(3, "us", 1))
    ranked = rerank_podcasts(facts, scores(facts), storefront_weights=WEIGHTS)
    assert [item.podcast_id for item in ranked] == [2, 1, 3]
    assert ranked[0].storefront == "cn", "shown source is the largest contribution"


def test_site_boost_is_bounded_and_stale_shows_are_damped():
    facts = (fact(1, "cn", 1), fact(2, "cn", 10))
    crowded = SiteSignals(podcast_followers={2: 10_000}, podcast_processed={2: 10_000})
    boosted = scores(facts, crowded)
    assert boosted[2] > scores(facts)[2]
    assert boosted[2] - scores(facts)[2] <= 0.25 + 1e-9
    stale = scores(facts, latest={1: (NOW - timedelta(days=90)).isoformat()})
    assert stale[1] == scores(facts)[1] / 2


def test_popular_episodes_mix_freshness_activity_diversity_and_caps():
    candidates = [episode(1, 1, 30), episode(2, 1, 1), episode(3, 1, 0), episode(4, 2, 2)]
    podcast = {1: 1.0, 2: 0.5}
    ordered = order_popular_episodes(
        candidates, podcast_scores=podcast, signals=SiteSignals(), now=NOW, limit=10
    )
    assert [item.id for item in ordered] == [3, 4, 2], "best per podcast first, max two each"
    lifted = order_popular_episodes(
        candidates,
        podcast_scores=podcast,
        signals=SiteSignals(episode_activity={1: 12}),
        now=NOW,
        limit=10,
    )
    assert lifted[0].id == 1, "episodes others processed and saved rise"


def test_co_follow_finds_shows_liked_by_people_with_shared_follows():
    similar = co_follow_scores({1, 2}, {7: {1, 2, 9}, 8: {3, 4}})
    assert set(similar) == {9}


def test_for_you_keeps_followed_shows_to_a_third_and_prefers_similar_new_shows():
    followed = frozenset({1})
    pool = [episode(i, 1, i) for i in range(1, 7)] + [
        episode(10 + i, 10 + i, i, category="Comedy") for i in range(6)
    ]
    weights = {1: 12}
    picked = recommend(tuple(pool), {}, podcast_weights=weights, limit=6, followed=followed)
    assert sum(1 for item in picked if item.podcast_id == 1) == 2
    similar = recommend(
        tuple(pool), {}, podcast_weights=weights, limit=6, followed=followed, similar={13: 5}
    )
    assert similar[0].podcast_id in {1, 13} and 13 in [item.podcast_id for item in similar[:3]]
    only_followed = recommend(
        tuple(e for e in pool if e.podcast_id == 1),
        {},
        podcast_weights=weights,
        limit=6,
        followed=followed,
    )
    assert len(only_followed) == 2, "per-podcast cap still holds; followed fill the remainder"


def test_site_signals_count_everyone_but_never_private_episodes(tmp_path):
    from podcast_news_lab.db import Database
    from podcast_news_lab.discovery.site_signals_store import SiteSignalsStore
    from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord

    database = Database(tmp_path / "signals.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(
        PodcastRecord(title="P", feed_url="https://example.test/p.xml", resolved_at=NOW)
    )
    public_id, private_id = database.upsert_episodes(
        podcast_id,
        [
            EpisodeRecord(
                guid=key,
                episode_key=key,
                title=key,
                published_at=NOW,
                enclosure_url=f"https://example.test/{key}.mp3",
                rss_item_hash=key,
            )
            for key in ("public", "private")
        ],
    )
    recent = (datetime.now(UTC) - timedelta(days=1)).isoformat()
    with database.connect() as connection:
        connection.execute(
            "INSERT INTO episode_private_access(user_id, episode_id, created_at) VALUES (2, ?, ?)",
            (private_id, recent),
        )
        for user_id in (2, 3):
            connection.execute(
                "INSERT INTO user_podcast_state(user_id, podcast_id, following, updated_at) "
                "VALUES (?, ?, 1, ?)",
                (user_id, podcast_id, recent),
            )
            for episode_id in (public_id, private_id):
                connection.execute(
                    "INSERT INTO user_episode_state(user_id, episode_id, starred, "
                    "last_played_at, updated_at) VALUES (?, ?, 1, ?, ?)",
                    (user_id, episode_id, recent, recent),
                )
    store = SiteSignalsStore(database)
    signals = store.load(datetime.now(UTC))
    assert signals.podcast_followers == {podcast_id: 2}
    assert signals.episode_activity == {public_id: 6.0}, "2 users x (star 2 + play 1)"
    assert store.follows_by_user() == {2: {podcast_id}, 3: {podcast_id}}


def identity(podcast_id, title, author, *, apple=False, episodes=()):
    from podcast_news_lab.discovery.podcast_identity import PodcastIdentity, normalize_text

    return PodcastIdentity(
        podcast_id=podcast_id,
        title=title,
        author=author,
        has_apple_id=apple,
        episode_titles=frozenset(normalize_text(item) for item in episodes),
    )


def test_cross_source_identity_needs_title_plus_author_or_shared_episode():
    from podcast_news_lab.discovery.podcast_identity import canonical_aliases

    aliases = canonical_aliases(
        [
            # Xiaoyuzhou record first by id, but the Apple-listed record is canonical.
            identity(92, "岩中花述", "GIADA | JustPod"),
            identity(2, "岩中花述", "GIADA", apple=True),
            # Different account names, same episodes: still the same show.
            identity(5, "天真不天真", "杨天真本真", apple=True, episodes=["Vol.12 关于勇气"]),
            identity(93, "天真 不天真", "HD746362y", episodes=["vol.12 关于勇气！"]),
            # Same name, nothing else in common: kept apart.
            identity(9, "搞钱女孩", "搞钱女孩小辉", apple=True, episodes=["第一期"]),
            identity(104, "搞钱女孩", "大花生就酱", episodes=["别的节目"]),
            identity(50, "硅谷101", "硅谷101"),
        ]
    )
    assert aliases == {92: 2, 93: 5}
