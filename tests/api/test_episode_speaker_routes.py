from __future__ import annotations

import sqlite3
from pathlib import Path

import httpx

from tests.api.support import seeded_client


def test_speakers_are_read_only_names_from_existing_evidence(tmp_path: Path) -> None:
    def reject_provider(request: httpx.Request) -> httpx.Response:
        raise AssertionError(f"Speaker projection must not call a provider: {request.url.path}")

    client = seeded_client(tmp_path, ai_transport=httpx.MockTransport(reject_provider))
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("UPDATE episodes SET description='<p>主播</p><p>Mengyi</p>' WHERE id=1")
        connection.execute("UPDATE segments SET speaker='A' WHERE episode_id=1")
    # FTS shadow tables settle at commit; compare committed states.
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        before = list(connection.iterdump())
    transcript = tmp_path / "data/transcripts/1.corrected.md"
    source = transcript.read_bytes()

    for _ in range(2):
        response = client.get("/api/episodes/1/speakers")
        assert response.status_code == 200
        assert response.json() == {
            "episode_id": 1,
            "speakers": {
                "A": {
                    "display_name": "Mengyi",
                    "source": "single_host_credit",
                    "evidence": "主播: Mengyi",
                }
            },
        }
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        assert list(connection.iterdump()) == before
    assert transcript.read_bytes() == source
    assert (
        client.get("/api/episodes/1?include_related=false").json()["sentences"][0]["speaker"] == "A"
    )


def test_speaker_route_empty_evidence_and_missing_episode(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    assert client.get("/api/episodes/1/speakers").json() == {"episode_id": 1, "speakers": {}}
    assert client.get("/api/episodes/12345/speakers").status_code == 404
