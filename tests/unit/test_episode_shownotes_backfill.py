from __future__ import annotations

import json
import logging
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import click
import typer

import podcast_news_lab.shownotes_cli as shownotes_cli
from podcast_news_lab.db import Database
from podcast_news_lab.episodes.shownotes_backfill import (
    EpisodeShownotesBackfillService,
    write_backfill_report,
)
from podcast_news_lab.episodes.shownotes_store import EpisodeShownotesStore
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord

SOURCE_FEED_URL = "https://www.xiaoyuzhoufm.com/podcast/source-podcast"
SEED_DETAIL_URL = "https://www.xiaoyuzhoufm.com/episode/source-seed"
CANDIDATE_DETAIL_URL = "https://www.xiaoyuzhoufm.com/episode/source-candidate"
FIXED_NOW = datetime(2026, 9, 4, 12, tzinfo=UTC)


def _podcast(feed_url: str) -> PodcastRecord:
    return PodcastRecord(
        title="测试播客",
        author="测试作者",
        feed_url=feed_url,
        resolved_at=FIXED_NOW,
    )


def _episode(
    key: str,
    title: str,
    published_at: datetime,
    *,
    description: str,
    episode_url: str,
) -> EpisodeRecord:
    return EpisodeRecord(
        guid=key,
        episode_key=key,
        title=title,
        published_at=published_at,
        description=description,
        duration_seconds=600,
        enclosure_url=f"https://cdn.example/{key}.mp3",
        enclosure_type="audio/mpeg",
        episode_url=episode_url,
        rss_item_hash=f"hash-{key}",
    )


def _feed(url: str, episodes: list[EpisodeRecord], *, available: int = 1) -> FeedResult:
    return FeedResult(
        podcast=_podcast(url),
        episodes=episodes,
        requested_count=len(episodes),
        available_count=available,
    )


def _seeded_database(tmp_path: Path) -> tuple[Database, int, int]:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(_podcast("https://example.com/feed.xml"))
    seed = _episode(
        "seed",
        "已验证节目",
        datetime(2026, 9, 1, tzinfo=UTC),
        description="<p>已有来源</p>",
        episode_url="https://example.com/seed",
    )
    candidate = _episode(
        "candidate",
        "待补全节目",
        datetime(2026, 9, 2, tzinfo=UTC),
        description="<p>简略节目说明</p>",
        episode_url="https://example.com/candidate",
    )
    seed_id, candidate_id = database.upsert_episodes(podcast_id, [seed, candidate])
    EpisodeShownotesStore(database).upsert_source(
        seed_id,
        source_type="xiaoyuzhou",
        source_url=SEED_DETAIL_URL,
        shownotes_html='<p><a href="https://example.com/seed">已有来源</a></p>',
        fetched_at="2026-09-03T00:00:00+00:00",
    )
    return database, podcast_id, candidate_id


def test_backfill_dry_run_then_apply_backs_up_and_resumes(tmp_path: Path) -> None:
    database, podcast_id, candidate_id = _seeded_database(tmp_path)
    seed_source = _episode(
        "source-seed",
        "已验证节目",
        datetime(2026, 9, 1, tzinfo=UTC),
        description="已有来源",
        episode_url=SEED_DETAIL_URL,
    )
    candidate_source = _episode(
        "source-candidate",
        "待补全节目",
        datetime(2026, 9, 2, tzinfo=UTC),
        description="列表说明",
        episode_url=CANDIDATE_DETAIL_URL,
    )
    rich_detail = candidate_source.model_copy(
        update={
            "description": (
                '<p><a href="https://example.com/detail">完整说明</a></p>'
                '<img src="https://images.example/detail.png">'
            )
        }
    )
    calls: list[tuple[str, int]] = []

    def fetcher(url: str, limit: int, *, timeout_seconds: float = 30) -> FeedResult:
        assert timeout_seconds == 9
        calls.append((url, limit))
        if url == SEED_DETAIL_URL:
            return _feed(SOURCE_FEED_URL, [seed_source])
        if url == SOURCE_FEED_URL:
            return _feed(SOURCE_FEED_URL, [candidate_source], available=250)
        if url == CANDIDATE_DETAIL_URL:
            return _feed(SOURCE_FEED_URL, [rich_detail])
        raise AssertionError(f"unexpected URL: {url}")

    service = EpisodeShownotesBackfillService(
        EpisodeShownotesStore(database),
        fetcher=fetcher,
        timeout_seconds=9,
        source_list_limit=10_000,
        clock=lambda: FIXED_NOW,
    )
    dry_run = service.run(apply=False, podcast_id=podcast_id)

    assert dry_run.mode == "dry-run"
    assert dry_run.backup_path is None
    assert dry_run.as_dict()["totals"] == {
        "podcast_count": 1,
        "configured_podcast_count": 1,
        "not_configured_podcast_count": 0,
        "incomplete_source_window_count": 1,
        "candidate_count": 1,
        "matched_count": 1,
        "would_update_count": 1,
        "updated_count": 0,
        "unmatched_count": 0,
        "unchanged_count": 0,
        "rejected_count": 0,
        "failure_count": 0,
    }
    with database.connect() as connection:
        assert (
            connection.execute(
                "SELECT 1 FROM episode_shownotes_sources WHERE episode_id=?",
                (candidate_id,),
            ).fetchone()
            is None
        )

    applied = service.run(
        apply=True,
        backup_dir=tmp_path / "backups",
        podcast_id=podcast_id,
    )

    assert applied.mode == "apply"
    assert applied.integrity_before == applied.integrity_after == "ok"
    assert applied.backup_path is not None
    backup_path = Path(applied.backup_path)
    assert backup_path.is_file()
    with sqlite3.connect(backup_path) as backup:
        assert (
            backup.execute(
                "SELECT 1 FROM episode_shownotes_sources WHERE episode_id=?",
                (candidate_id,),
            ).fetchone()
            is None
        )
    with sqlite3.connect(database.path) as live:
        assert live.execute(
            "SELECT source_url FROM episode_shownotes_sources WHERE episode_id=?",
            (candidate_id,),
        ).fetchone() == (CANDIDATE_DETAIL_URL,)
        assert live.execute(
            "SELECT description FROM episodes WHERE id=?",
            (candidate_id,),
        ).fetchone() == ("<p>简略节目说明</p>",)

    resumed = service.run(
        apply=True,
        backup_dir=tmp_path / "backups",
        podcast_id=podcast_id,
    )
    assert resumed.podcasts == ()
    assert resumed.backup_path is None
    assert calls == [
        (SEED_DETAIL_URL, 1),
        (SOURCE_FEED_URL, 10_000),
        (CANDIDATE_DETAIL_URL, 1),
        (SEED_DETAIL_URL, 1),
        (SOURCE_FEED_URL, 10_000),
        (CANDIDATE_DETAIL_URL, 1),
    ]

    report_path = write_backfill_report(applied, tmp_path / "reports")
    assert json.loads(report_path.read_text(encoding="utf-8"))["totals"]["updated_count"] == 1


def test_shownotes_cli_defaults_to_dry_run_and_writes_a_report(
    tmp_path: Path,
    monkeypatch,
    capsys,
) -> None:
    captured: dict[str, object] = {}
    fake_report = SimpleNamespace(
        failure_count=0,
        as_dict=lambda: {"mode": "dry-run", "totals": {"candidate_count": 3}},
    )

    class FakeService:
        def __init__(self, store, **kwargs) -> None:  # noqa: ANN001
            captured.update(store=store, **kwargs)

        def run(self, **kwargs):  # noqa: ANN003, ANN202
            captured.update(kwargs)
            return fake_report

    def fake_write(report, report_dir):  # noqa: ANN001, ANN202
        assert report is fake_report
        captured["report_dir"] = report_dir
        return report_dir / "report.json"

    monkeypatch.setattr(shownotes_cli, "EpisodeShownotesBackfillService", FakeService)
    monkeypatch.setattr(shownotes_cli, "write_backfill_report", fake_write)
    context = typer.Context(click.Command("test"))
    context.obj = SimpleNamespace(
        database=SimpleNamespace(),
        config=SimpleNamespace(
            download=SimpleNamespace(timeout_seconds=12),
            storage=SimpleNamespace(root=tmp_path),
        ),
        logger=logging.getLogger("test-shownotes-backfill-cli"),
    )

    shownotes_cli.backfill_shownotes(
        context,
        apply=False,
        podcast_id=7,
        source_list_limit=321,
    )

    payload = json.loads(capsys.readouterr().out)
    assert payload["mode"] == "dry-run"
    assert payload["report_path"] == str(tmp_path / "reports" / "report.json")
    assert captured["timeout_seconds"] == 12
    assert captured["source_list_limit"] == 321
    assert captured["apply"] is False
    assert captured["podcast_id"] == 7
    assert captured["backup_dir"] == tmp_path / "backups"
