import copy
import json

import httpx
import pytest

from experiments.knowledge_reference_lab.collect_podwise_open_api import (
    AuthenticationError,
    CollectionError,
    batch_path,
    build_artifacts,
    collect_episode,
    episode_id,
    fetch_resource,
    load_credentials,
    main,
    validate_response,
)


@pytest.fixture
def responses():
    episode = {"seq": 12, "title": "Fixture episode", "podcastName": "Fixture show"}
    return {
        "summary": {
            "success": True,
            "episode": episode,
            "result": {
                "summary": "The original summary; punctuation stays.",
                "takeaways": ["One takeaway.", "Another takeaway."],
                "chapters": [
                    {
                        "time": "00:01:00",
                        "title": "Chapter",
                        "summary": "Original outline.",
                        "has_ads": True,
                    }
                ],
                "mindmap": "# Episode\n## Chapter\n### Topic\n- Fact\n",
                "qas": [
                    {
                        "question": "Why?",
                        "answer": "Because.",
                        "question_speaker": "Host",
                        "answer_speaker": "Guest",
                    }
                ],
                "keywords": [{"key": "Term", "desc": "Original definition."}],
                "highlights": [{"time": "00:02:00", "content": "Original highlight."}],
                "chapter_parts": [{"time": "00:01:00", "title": "Part", "start": 1, "end": 3}],
            },
        },
        "transcripts": {
            "success": True,
            "episode": episode,
            "result": [
                {
                    "time": "00:01:00",
                    "start": 60000,
                    "end": 62000,
                    "speaker": "Host",
                    "content": "Original source.",
                },
                {"time": "00:01:02", "start": 62000, "content": "Unmerged source."},
            ],
        },
    }


def test_accepts_only_positive_ids_and_official_episode_urls():
    assert episode_id("12") == 12
    assert episode_id("https://app.podwise.ai/dashboard/episodes/12?tab=mindmap") == 12
    for value in (
        "0",
        "-1",
        "http://podwise.ai/dashboard/episodes/12",
        "https://podwise.ai.evil.test/dashboard/episodes/12",
        "https://user@podwise.ai/dashboard/episodes/12",
    ):
        with pytest.raises(CollectionError):
            episode_id(value)


def test_exports_all_eight_categories_without_rewriting_source(responses):
    original = copy.deepcopy(responses)
    files, categories = build_artifacts(responses["summary"], responses["transcripts"], 12)
    assert len(categories) == 8
    assert {item["status"] for item in categories.values()} == {"available"}
    assert files["02-mindmap.md"] == responses["summary"]["result"]["mindmap"].encode()
    assert b"Original outline." in files["05-outline.md"]
    assert b"[ad]" in files["05-outline.md"]
    assert b"Question speaker: Host" in files["06-qa.md"]
    assert b"Answer speaker: Guest" in files["06-qa.md"]
    assert files["01-transcript.md"].count(b"Original source.") == 1
    assert b"Unmerged source." in files["01-transcript.md"]
    assert responses == original
    assert not any(name.endswith(".xmind") for name in files)


def test_empty_and_missing_categories_are_not_fabricated(responses):
    responses["summary"]["result"].pop("mindmap")
    responses["summary"]["result"]["qas"] = []
    files, categories = build_artifacts(responses["summary"], responses["transcripts"], 12)
    assert categories["mindmap"]["status"] == "missing"
    assert categories["qa"]["status"] == "empty"
    assert "02-mindmap.md" not in files
    assert "06-qa.md" not in files


def test_nullable_optional_fields_match_the_upstream_go_client(responses):
    responses["summary"]["result"]["qas"][0]["question_speaker"] = None
    responses["transcripts"]["result"][0]["speaker"] = None
    files, categories = build_artifacts(responses["summary"], responses["transcripts"], 12)
    assert categories["qa"]["status"] == "available"
    assert b"Question speaker" not in files["06-qa.md"]
    assert b"Original source." in files["01-transcript.md"]


def test_rejects_success_false_wrong_identity_and_invalid_shapes(responses):
    for field, value in (("success", False), ("episode", {"seq": 13}), ("result", [])):
        payload = copy.deepcopy(responses["summary"])
        payload[field] = value
        with pytest.raises(CollectionError):
            validate_response(payload, 12, "summary")
    responses["summary"]["result"]["takeaways"] = [{"text": "not a string"}]
    with pytest.raises(CollectionError):
        validate_response(responses["summary"], 12, "summary")


def test_collector_uses_two_gets_preserves_raw_and_reuses_complete_snapshot(tmp_path, responses):
    requests = []

    def handle(request):
        requests.append((request.method, request.url.path))
        return httpx.Response(200, json=responses[request.url.path.rsplit("/", 1)[-1]])

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        first = collect_episode(client, tmp_path, 12)
        cached = collect_episode(client, tmp_path, 12)
    assert first["content_complete"] is True
    assert cached["state"] == "cached"
    assert requests == [
        ("GET", "/api/open/v1/episodes/12/summary"),
        ("GET", "/api/open/v1/episodes/12/transcripts"),
    ]
    folder = tmp_path / "episode-12"
    raw = json.loads((folder / "raw-summary.json").read_text())
    assert raw == responses["summary"]
    assert raw["result"]["chapter_parts"][0]["end"] == 3
    metadata = json.loads((folder / "metadata.json").read_text())
    assert len(metadata["categories"]) == 8
    assert metadata["source"]["methods"] == ["GET"]


def test_resume_only_fetches_failed_resource(tmp_path, responses):
    paths = []
    failed = False

    def handle(request):
        nonlocal failed
        resource = request.url.path.rsplit("/", 1)[-1]
        paths.append(resource)
        if resource == "transcripts" and not failed:
            failed = True
            return httpx.Response(404, json={"message": "not processed"})
        return httpx.Response(200, json=responses[resource])

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        with pytest.raises(CollectionError, match="HTTP 404"):
            collect_episode(client, tmp_path, 12)
        assert not (tmp_path / "episode-12/metadata.json").exists()
        assert collect_episode(client, tmp_path, 12)["content_complete"] is True
    assert paths == ["summary", "transcripts", "transcripts"]


def test_respects_rate_limit_and_never_follows_redirects(responses):
    calls = []
    sleeps = []

    def handle(request):
        calls.append(request)
        if len(calls) == 1:
            return httpx.Response(429, headers={"Retry-After": "4"})
        return httpx.Response(200, json=responses["summary"])

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        result = fetch_resource(client, 12, "summary", sleep=sleeps.append)
    assert json.loads(result) == responses["summary"]
    assert sleeps == [4.0]
    assert len(calls) == 2

    redirected = []

    def redirect(request):
        redirected.append(request.url.host)
        return httpx.Response(302, headers={"Location": "https://unrelated.test/"})

    with (
        httpx.Client(transport=httpx.MockTransport(redirect), follow_redirects=True) as client,
        pytest.raises(CollectionError, match="HTTP 302"),
    ):
        fetch_resource(client, 12, "summary")
    assert redirected == ["app.podwise.ai"]


def test_authorization_and_failure_bodies_are_not_leaked_or_retried():
    calls = []

    def handle(request):
        calls.append(request)
        return httpx.Response(401, json={"message": "secret-value-must-not-leak"})

    with (
        httpx.Client(transport=httpx.MockTransport(handle)) as client,
        pytest.raises(AuthenticationError) as error,
    ):
        fetch_resource(client, 12, "summary")
    assert len(calls) == 1
    assert "secret-value" not in str(error.value)


def test_wrong_episode_and_unsuccessful_200_are_not_saved(tmp_path, responses):
    responses["summary"]["episode"] = {"seq": 99}
    with (
        httpx.Client(
            transport=httpx.MockTransport(lambda _: httpx.Response(200, json=responses["summary"]))
        ) as client,
        pytest.raises(CollectionError, match="identity"),
    ):
        collect_episode(client, tmp_path, 12)
    assert not (tmp_path / "episode-12/raw-summary.json").exists()
    with (
        httpx.Client(
            transport=httpx.MockTransport(
                lambda _: httpx.Response(200, json={"success": False, "message": "hidden"})
            )
        ) as client,
        pytest.raises(CollectionError, match="did not confirm success"),
    ):
        collect_episode(client, tmp_path, 12)
    assert not (tmp_path / "episode-12/metadata.json").exists()


def test_changed_snapshot_is_protected(tmp_path, responses):
    with httpx.Client(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json=responses[request.url.path.rsplit("/", 1)[-1]])
        )
    ) as client:
        collect_episode(client, tmp_path, 12)
        summary = tmp_path / "episode-12/03-summary.md"
        summary.write_text("User-edited reference")
        with pytest.raises(CollectionError, match="hash changed"):
            collect_episode(client, tmp_path, 12)
        assert summary.read_text() == "User-edited reference"


def test_symlink_and_batch_escape_are_rejected(tmp_path):
    target = tmp_path / "outside.json"
    target.write_text("protected")
    folder = tmp_path / "episode-12"
    folder.mkdir()
    (folder / "raw-summary.json").symlink_to(target)
    with httpx.Client() as client, pytest.raises(CollectionError, match="symbolic links"):
        collect_episode(client, tmp_path, 12)
    assert target.read_text() == "protected"
    with pytest.raises(CollectionError):
        batch_path("../../outside")


def test_credentials_are_explicit_and_only_sent_to_official_origin(tmp_path):
    with pytest.raises(CollectionError, match="authorization is missing"):
        load_credentials(None, {})
    path = tmp_path / "podwise.toml"
    path.write_text('api_key = "fixture-config-key"\n')
    assert load_credentials(path, {}) == "fixture-config-key"
    assert load_credentials(path, {"PODWISE_API_KEY": "fixture-env-key"}) == "fixture-env-key"
    assert (
        load_credentials(path, {"PODWISE_API_KEY": "", "PODWISE_API_URL": ""})
        == "fixture-config-key"
    )
    with pytest.raises(CollectionError, match="official Podwise API"):
        load_credentials(
            None, {"PODWISE_API_KEY": "fixture-key", "PODWISE_API_URL": "http://evil.test"}
        )


def test_dry_run_needs_no_credentials_or_network(capsys, monkeypatch, tmp_path):
    from experiments.knowledge_reference_lab import collect_podwise_open_api as collector

    monkeypatch.setattr(collector, "LOCAL_ROOT", tmp_path / "local")
    assert main(["12", "12", "13", "--batch", "dry-run", "--dry-run"]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["episode_ids"] == [12, 13]
    assert report["network_used"] is False
    assert not (tmp_path / "local").exists()
