from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from podcast_news_lab.api.app import PROJECT_ROOT
from podcast_news_lab.api.beta import DisabledBetaCredentials, create_beta_app


@pytest.fixture
def beta(tmp_path: Path):
    app = create_beta_app(
        {"PNLAB_BETA_READ_ONLY": "1", "PNLAB_BETA_DATA_ROOT": str(tmp_path / "beta")}
    )
    with TestClient(app) as client:
        yield client


@pytest.mark.parametrize("path", ["/api/health", "/api/stats", "/api/episodes", "/api/podcasts"])
def test_beta_allows_content_reads(beta, path):
    assert beta.get(path).status_code == 200


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
def test_beta_rejects_mutations_even_with_claimed_admin_identity(beta, method):
    response = beta.request(
        method,
        "/api/ai/settings",
        json={"enabled": True},
        headers={"Authorization": "Bearer synthetic-admin", "X-Role": "admin"},
    )
    assert response.status_code == 403


@pytest.mark.parametrize(
    "path",
    [
        "/api/ai/settings",
        "/api/ai/providers",
        "/api/asr/providers",
        "/api/jobs",
        "/api/health/integrity",
        "/openapi.json",
        "/docs",
        "/redoc",
        "/api/unknown",
        "/api/episodes/1/../ai/settings",
        "/api/episodes/1%2F..%2Fai%2Fsettings",
    ],
)
def test_beta_rejects_management_and_unknown_reads(beta, path):
    assert beta.get(path).status_code == 403
    assert beta.head(path).status_code == 403


def test_beta_uses_only_an_explicit_independent_root(tmp_path):
    for env in [
        {},
        {"PNLAB_BETA_READ_ONLY": "1"},
        {"PNLAB_BETA_READ_ONLY": "1", "PNLAB_BETA_DATA_ROOT": str(PROJECT_ROOT / "data")},
    ]:
        with pytest.raises(ValueError):
            create_beta_app(env)


def test_beta_credentials_ignore_ambient_keys(monkeypatch):
    monkeypatch.setenv("PNLAB_AI_API_KEY", "synthetic-key-never-used")
    store = DisabledBetaCredentials()
    assert store.get() is None
    assert store.get("asr-profile-1") is None
    with pytest.raises(RuntimeError):
        store.set("synthetic-key")


def test_beta_rejects_every_registered_mutation_before_side_effects(beta):
    for route in beta.app.routes:
        for method in getattr(route, "methods", set()) - {"GET", "HEAD"}:
            path = route.path.replace("{episode_id}", "1").replace("{podcast_id}", "1")
            assert beta.request(method, path, json={}).status_code == 403, (method, path)


def test_beta_rejects_symlink_into_personal_checkout(tmp_path):
    link = tmp_path / "personal-link"
    link.symlink_to(PROJECT_ROOT / "data", target_is_directory=True)
    with pytest.raises(ValueError):
        create_beta_app({"PNLAB_BETA_READ_ONLY": "1", "PNLAB_BETA_DATA_ROOT": str(link)})
