"""Regression tests for :int path converters and route-level hosted authorization."""

from __future__ import annotations

from pathlib import Path

from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from podcast_news_lab.accounts.actor import Actor, acting_as
from podcast_news_lab.accounts.api import (
    EpisodeUnlockRequiredError,
    episode_unlocked_dependency,
    episode_visibility_dependency,
)
from podcast_news_lab.accounts.store import User
from podcast_news_lab.ai.provider_key_api import create_ai_provider_key_router
from podcast_news_lab.ai.provider_store import AIProviderStore
from podcast_news_lab.api.app import create_app
from podcast_news_lab.api.beta import create_beta_app
from podcast_news_lab.asr.api import create_asr_provider_router
from podcast_news_lab.asr.provider_store import ASRProviderStore
from podcast_news_lab.episodes.ai_api import create_episode_ai_router
from podcast_news_lab.episodes.media_api import create_episode_media_router
from podcast_news_lab.episodes.summary_api import create_episode_summary_router

from .test_user_isolation import _upload_as, hosted_users


def _non_canonical_variants(resource_id: int) -> list[str]:
    """Path segment forms that Pydantic coerces to int but Starlette :int rejects."""
    # Note: 1_0 coerces to 10; for single-digit IDs we also test 0_{id} (coerces to {id})
    # alongside 1_0 to cover underscore digit separators in both directions.
    return [
        f"+{resource_id}",
        f"0_{resource_id}",
        "1_0",
        f"%20{resource_id}%20",
    ]


def test_hosted_non_canonical_path_segments_never_bypass_gates(tmp_path: Path) -> None:
    alice, bob, database = hosted_users(tmp_path)
    priv_ep_id = _upload_as(database, 2, "c" * 64, "爱丽丝的私密音频")
    pub_ep_id = 1
    provider_id = AIProviderStore(database).ensure_defaults()[0]["id"]
    with database.connect() as connection:
        row = connection.execute(
            "SELECT id FROM asr_provider_profiles ORDER BY id LIMIT 1"
        ).fetchone()
        if row is not None:
            asr_profile_id = int(row[0])
        else:
            asr_profile_id = int(
                ASRProviderStore(database, secret_store=None).create_profile(
                    provider_type="openai_compatible",
                    display_name="Test ASR",
                    base_url="https://asr.example/v1",
                    selected_model="whisper-1",
                )["id"]
            )

    # Create a list owned by bob so we can test list-episode membership endpoints.
    bob_list = bob.post("/api/lists", json={"name": "鲍勃的列表"})
    assert bob_list.status_code == 200, bob_list.text
    bob_list_id = bob_list.json()["id"]

    # Baseline (canonical IDs) as non-admin member bob:
    assert bob.get(f"/api/episodes/{priv_ep_id}/audio").status_code == 404
    locked_export = bob.get(f"/api/episodes/{pub_ep_id}/export/markdown")
    assert locked_export.status_code == 402
    assert locked_export.json()["unlock_required"] is True
    assert bob.post(f"/api/episodes/{pub_ep_id}/summary-preview", json={}).status_code == 403
    assert bob.post(f"/api/episodes/{pub_ep_id}/ai", json={"task": "knowledge"}).status_code == 403
    assert bob.get(f"/api/ai/providers/{provider_id}/keys").status_code == 403
    assert bob.get(f"/api/asr/providers/{asr_profile_id}/verification-runs").status_code == 403
    assert bob.put(f"/api/lists/{bob_list_id}/episodes/{priv_ep_id}").status_code == 404

    # Non-canonical variants (+N, 0_N, 1_0, %20N%20) must be rejected and never reach handlers:
    for seg in _non_canonical_variants(priv_ep_id):
        resp = bob.get(f"/api/episodes/{seg}/audio")
        assert resp.status_code in {400, 404}, (seg, resp.status_code, resp.text)
        list_resp = bob.put(f"/api/lists/{bob_list_id}/episodes/{seg}")
        assert list_resp.status_code in {400, 404}, (seg, list_resp.status_code, list_resp.text)

    for seg in _non_canonical_variants(pub_ep_id):
        export_resp = bob.get(f"/api/episodes/{seg}/export/markdown")
        assert export_resp.status_code in {400, 402, 404}, (seg, export_resp.status_code)
        assert export_resp.status_code != 200

        summary_resp = bob.post(f"/api/episodes/{seg}/summary-preview", json={})
        assert summary_resp.status_code in {403, 404, 422}, (seg, summary_resp.status_code)
        assert summary_resp.status_code != 409

        ai_resp = bob.post(f"/api/episodes/{seg}/ai", json={"task": "knowledge"})
        assert ai_resp.status_code in {403, 404, 422}, (seg, ai_resp.status_code)

    for seg in _non_canonical_variants(bob_list_id):
        assert bob.get(f"/api/lists/{seg}").status_code == 404
        assert bob.put(f"/api/lists/{seg}/episodes/{priv_ep_id}").status_code in {400, 404}

    for seg in _non_canonical_variants(provider_id):
        keys_resp = bob.get(f"/api/ai/providers/{seg}/keys")
        assert keys_resp.status_code in {403, 404, 422}, (seg, keys_resp.status_code)
        assert keys_resp.status_code != 200

    for seg in _non_canonical_variants(asr_profile_id):
        runs_resp = bob.get(f"/api/asr/providers/{seg}/verification-runs")
        assert runs_resp.status_code in {403, 404, 422}, (seg, runs_resp.status_code)
        assert runs_resp.status_code != 200

    # Static path under /api/episodes/ must continue working in hosted mode.
    assert alice.post("/api/episodes/inbox/dismiss").status_code == 200


def test_route_level_dependencies_enforce_authz_without_middleware(tmp_path: Path) -> None:
    """Verify FastAPI route dependencies enforce visibility, unlock, and admin independently."""
    _alice, _bob, database = hosted_users(tmp_path)
    priv_ep_id = _upload_as(database, 2, "d" * 64, "私密单集")
    pub_ep_id = 1

    app = FastAPI()

    @app.exception_handler(EpisodeUnlockRequiredError)
    async def _unlock_handler(_request: Request, error: EpisodeUnlockRequiredError) -> JSONResponse:
        return JSONResponse(
            {"detail": str(error.detail), "unlock_required": True},
            status_code=error.status_code,
        )

    member = User(
        id=3,
        email="b@example.com",
        role="member",
        status="active",
        display_name="Bob",
        created_at="2026-01-01T00:00:00Z",
        last_login_at=None,
    )

    @app.middleware("http")
    async def _inject_member(request: Request, call_next):
        request.state.user = member
        with acting_as(Actor(user_id=member.id, hosted=True)):
            return await call_next(request)

    called: list[str] = []

    class BoomService:
        def __getattr__(self, name: str):
            def _fail(*args, **kwargs):
                called.append(name)
                raise AssertionError(f"Handler should not have called service.{name}")

            return _fail

    ep_visible = [Depends(episode_visibility_dependency(database))]
    ep_unlocked = [Depends(episode_unlocked_dependency(lambda ep_id: ep_id == pub_ep_id))]
    boom = BoomService()

    app.include_router(
        create_episode_media_router(
            boom, episode_dependencies=ep_visible, unlocked_dependencies=ep_unlocked
        )
    )
    app.include_router(
        create_episode_ai_router(boom, provider_error_detail=str),
        dependencies=ep_visible,
    )
    app.include_router(
        create_episode_summary_router(boom, provider_error_detail=str),
        dependencies=ep_visible,
    )
    app.include_router(create_ai_provider_key_router(boom))
    app.include_router(create_asr_provider_router(boom, boom, boom))

    with TestClient(app) as client:
        # Canonical IDs blocked by route dependencies without any ASGI gate middleware:
        assert client.get(f"/api/episodes/{priv_ep_id}/audio").status_code == 404
        export = client.get(f"/api/episodes/{pub_ep_id}/export/markdown")
        assert export.status_code == 402 and export.json()["unlock_required"] is True
        assert client.post(f"/api/episodes/{pub_ep_id}/summary-preview", json={}).status_code == 403
        assert (
            client.post(f"/api/episodes/{pub_ep_id}/ai", json={"task": "knowledge"}).status_code
            == 403
        )
        assert client.get("/api/ai/providers/1/keys").status_code == 403
        assert client.get("/api/asr/providers/1/verification-runs").status_code == 403
        assert client.get("/api/asr/providers/verification-runs/run-1").status_code == 403

        # Non-canonical IDs rejected at routing by :int converters:
        assert client.get(f"/api/episodes/+{priv_ep_id}/audio").status_code == 404
        assert client.get(f"/api/episodes/+{pub_ep_id}/export/markdown").status_code == 404
        assert (
            client.post(f"/api/episodes/+{pub_ep_id}/summary-preview", json={}).status_code == 404
        )
        assert client.get("/api/ai/providers/+1/keys").status_code == 404
        assert client.get("/api/asr/providers/+1/verification-runs").status_code == 404

    assert called == []


def test_local_and_beta_modes_remain_unaffected(tmp_path: Path) -> None:
    local_app = create_app(tmp_path / "local.sqlite3", tmp_path / "local_data")
    with TestClient(local_app) as client:
        assert client.get("/api/ai/providers").status_code == 200
        assert client.get("/api/ai/providers/1/keys").status_code in {200, 404}
        assert client.get("/api/ai/providers/+1/keys").status_code == 404

    beta_root = tmp_path / "beta_data"
    beta_root.mkdir()
    beta_app = create_beta_app(
        {
            "PNLAB_BETA_READ_ONLY": "1",
            "PNLAB_BETA_DATA_ROOT": str(beta_root),
        }
    )
    with TestClient(beta_app) as beta_client:
        assert beta_client.get("/api/health").status_code == 200
        assert beta_client.get("/api/episodes").status_code == 200
        assert beta_client.post("/api/episodes/1/summary-preview", json={}).status_code == 403
