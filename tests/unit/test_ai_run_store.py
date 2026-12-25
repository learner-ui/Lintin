from __future__ import annotations

import hashlib

from podcast_news_lab.ai.run_store import AIRunStore
from podcast_news_lab.db import Database


def _seed_episode(database: Database) -> None:
    with database.connect() as connection:
        connection.execute(
            """
            INSERT INTO ai_providers(
                id, secret_account, provider_name, base_url, api_mode, model,
                reasoning_effort, enabled, is_active, created_at, updated_at
            ) VALUES (1, 'fixture-account', 'OpenAI Compatible',
                      'https://llm.example.test/v1', 'chat_completions',
                      'fixture-model', 'default', 1, 0, '2026-08-31', '2026-08-31')
            """
        )
        connection.execute(
            """
            INSERT INTO podcasts(
                id, title, author, description, image_url, feed_url, resolved_at
            ) VALUES (1, '播客', '作者', '', NULL,
                      'https://example.com/feed.xml', '2026-08-31')
            """
        )
        connection.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, description,
                duration_seconds, enclosure_url, rss_item_hash, created_at, updated_at
            ) VALUES (1, 1, 'episode-1', '单集', '2026-08-31', '', 60,
                      'https://example.com/audio.mp3', 'hash', '2026-08-31', '2026-08-31')
            """
        )


def _provider() -> dict[str, object]:
    return {
        "id": 1,
        "provider_name": "OpenAI Compatible",
        "base_url": "https://llm.example.test/v1",
        "api_mode": "chat_completions",
        "reasoning_effort": "default",
        "model": "fixture-model",
    }


def _input_hash(system: str, user: str) -> str:
    return hashlib.sha256(f"{system}\n\n{user}".encode()).hexdigest()


def test_find_succeeded_by_input_requires_exact_run_identity(tmp_path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    _seed_episode(database)
    store = AIRunStore(database)
    provider = _provider()

    store.start(
        run_id="desired",
        task="transcript.cleanup",
        episode_id=1,
        question=None,
        input_sha256=_input_hash("system", "user"),
        provider=provider,
        prompt_version="cleanup-v1",
        citations=[],
        retrieval_run_id=None,
        started_at="2026-08-31T00:00:00+00:00",
    )
    store.succeed(
        "desired",
        latency_ms=1,
        api_mode="chat_completions",
        usage={},
        output={"segments": [{"segment_id": "1"}]},
        output_path="",
    )
    store.start(
        run_id="other-input",
        task="transcript.cleanup",
        episode_id=1,
        question=None,
        input_sha256=_input_hash("other", "input"),
        provider=provider,
        prompt_version="cleanup-v1",
        citations=[],
        retrieval_run_id=None,
        started_at="2026-08-31T00:01:00+00:00",
    )
    store.succeed(
        "other-input",
        latency_ms=1,
        api_mode="chat_completions",
        usage={},
        output={"segments": [{"segment_id": "2"}]},
        output_path="",
    )

    rows = store.find_succeeded_by_input(
        task="transcript.cleanup",
        episode_id=1,
        provider=provider,
        prompt_version="cleanup-v1",
        system="system",
        user="user",
    )

    assert [row["id"] for row in rows] == ["desired"]
    assert rows[0]["output_json"]


def test_find_succeeded_by_input_excludes_failed_runs(tmp_path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    _seed_episode(database)
    store = AIRunStore(database)
    provider = _provider()
    store.start(
        run_id="failed",
        task="transcript.cleanup",
        episode_id=1,
        question=None,
        input_sha256=_input_hash("system", "user"),
        provider=provider,
        prompt_version="cleanup-v1",
        citations=[],
        retrieval_run_id=None,
        started_at="2026-08-31T00:00:00+00:00",
    )
    store.fail("failed", latency_ms=1, error="fixture failure")

    assert (
        store.find_succeeded_by_input(
            task="transcript.cleanup",
            episode_id=1,
            provider=provider,
            prompt_version="cleanup-v1",
            system="system",
            user="user",
        )
        == []
    )


def test_a_configured_auto_mode_reuses_runs_answered_by_any_mode(tmp_path) -> None:
    # Successful runs record the answering mode; the lookup passes the configured one.
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    _seed_episode(database)
    store = AIRunStore(database)
    auto = {**_provider(), "api_mode": "auto"}
    store.start(
        run_id="streamed",
        task="transcript.cleanup",
        episode_id=1,
        question=None,
        input_sha256=_input_hash("system", "user"),
        provider=auto,
        prompt_version="cleanup-v1",
        citations=[],
        retrieval_run_id=None,
        started_at="2026-10-30T00:00:00+00:00",
    )
    store.succeed(
        "streamed",
        latency_ms=1,
        api_mode="responses_stream",
        usage={},
        output={"segments": []},
        output_path="",
    )

    def lookup(provider):
        return store.find_succeeded_by_input(
            task="transcript.cleanup",
            episode_id=1,
            provider=provider,
            prompt_version="cleanup-v1",
            system="system",
            user="user",
        )

    assert [row["id"] for row in lookup(auto)] == ["streamed"]
    assert [row["id"] for row in lookup({**auto, "api_mode": "responses"})] == ["streamed"]
    assert lookup({**auto, "api_mode": "chat_completions"}) == []
    assert lookup({**auto, "model": "other-model"}) == []
