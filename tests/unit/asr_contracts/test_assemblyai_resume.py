import json

import httpx
import pytest

from podcast_news_lab.asr.assemblyai import AssemblyAIASRAdapter
from podcast_news_lab.asr.contracts import ASRProviderError

from .support import FIXTURES, request


def test_completed_body_is_saved_before_validation_and_resumed_without_network(tmp_path):
    raw = json.loads((FIXTURES / "assemblyai_universal_3_5_pro.json").read_text())
    raw["words"][0]["end"] = -1
    calls = []

    def handle(req):
        calls.append(req.method)
        return httpx.Response(200, json=raw)

    req = request(tmp_path).model_copy(update={"source_url": "https://example.org/audio.mp3"})
    with AssemblyAIASRAdapter(
        "key", checkpoint_dir=tmp_path / "checkpoints", transport=httpx.MockTransport(handle)
    ) as adapter:
        with pytest.raises(ASRProviderError):
            adapter.transcribe(req)
        saved = adapter.checkpoint_for(req).read()
        assert json.loads(saved["body"]) == raw
        with pytest.raises(ASRProviderError):
            adapter.transcribe(req)
    assert calls == ["POST"]


def test_poll_failure_resumes_same_id_and_transient_reads_retry(tmp_path):
    raw = (FIXTURES / "assemblyai_universal_3_5_pro.json").read_bytes()
    calls = []
    available = False

    def handle(req):
        calls.append((req.method, req.url.path))
        if req.method == "POST":
            return httpx.Response(200, json={"id": "fixture-assemblyai-001", "status": "queued"})
        return httpx.Response(200, content=raw) if available else httpx.Response(503)

    req = request(tmp_path).model_copy(update={"source_url": "https://example.org/audio.mp3"})
    with AssemblyAIASRAdapter(
        "key",
        checkpoint_dir=tmp_path / "checkpoints",
        sleep=lambda _: None,
        transport=httpx.MockTransport(handle),
    ) as adapter:
        with pytest.raises(ASRProviderError):
            adapter.transcribe(req)
        assert len(calls) == 5  # one submission, four bounded GET attempts
        available = True
        result = adapter.transcribe_with_response(req)
        assert result.raw_body == raw
        assert calls[-1] == ("GET", "/v2/transcript/fixture-assemblyai-001")
        count = len(calls)
        assert adapter.transcribe_with_response(req).raw_body == raw
        assert len(calls) == count
    assert sum(method == "POST" for method, _ in calls) == 1


def test_uncertain_submission_and_corrupt_checkpoint_never_resubmit(tmp_path):
    calls = []

    def handle(req):
        calls.append(req.method)
        raise httpx.ReadTimeout("fixture", request=req)

    req = request(tmp_path).model_copy(update={"source_url": "https://example.org/audio.mp3"})
    with AssemblyAIASRAdapter(
        "key", checkpoint_dir=tmp_path / "checkpoints", transport=httpx.MockTransport(handle)
    ) as adapter:
        for _ in range(2):
            with pytest.raises(ASRProviderError):
                adapter.transcribe(req)
        checkpoint = adapter.checkpoint_for(req)
        checkpoint.path.write_text("invalid")
        with pytest.raises(ValueError):
            adapter.transcribe(req)
    assert calls == ["POST"]


def test_definite_rejection_allows_next_explicit_attempt_and_lock_blocks_duplicates(tmp_path):
    calls = []
    raw = (FIXTURES / "assemblyai_universal_3_5_pro.json").read_bytes()

    def handle(req):
        calls.append(req.method)
        return httpx.Response(401) if len(calls) == 1 else httpx.Response(200, content=raw)

    req = request(tmp_path).model_copy(update={"source_url": "https://example.org/audio.mp3"})
    with AssemblyAIASRAdapter(
        "key", checkpoint_dir=tmp_path / "checkpoints", transport=httpx.MockTransport(handle)
    ) as adapter:
        with (
            adapter.checkpoint_for(req).lock(),
            pytest.raises(ValueError, match="already has an active"),
        ):
            adapter.transcribe(req)
        assert not calls
        with pytest.raises(ASRProviderError):
            adapter.transcribe(req)
        assert adapter.transcribe_with_response(req).raw_body == raw
    assert calls == ["POST", "POST"]
