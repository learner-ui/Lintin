import httpx
import pytest

from podcast_news_lab.ai_provider import OpenAICompatibleClient, ProviderSettings
from podcast_news_lab.provider_error_envelope import ProviderResponseError


@pytest.mark.parametrize("mode", ["chat_completions", "responses", "auto"])
@pytest.mark.parametrize(("error", "kind"), [
    ({"type": "server_error", "code": None, "message": "private-upstream-url: EOF"}, "server"),
    ({"type": "invalid_request_error", "code": "invalid_api_key"}, "authentication"),
    ({"code": "insufficient_quota"}, "quota"),
    ({"type": "rate_limit_error"}, "rateLimited"),
    ({"type": "invalid_request_error"}, "request"),
    ({"message": "private-response"}, "unknown"),
    ("private-error", "unknown"),
])
def test_http_200_error_is_not_empty_output_or_protocol_fallback(mode, error, kind):
    calls = []

    def handler(request):
        calls.append(request.url.path)
        return httpx.Response(200, json={"error": error, "output_text": "partial",
            "choices": [{"message": {"content": "partial"}}]})

    client = OpenAICompatibleClient(ProviderSettings(provider_name="fixture",
        base_url="https://fixture.invalid/v1", api_mode=mode, model="fixture-model",
        reasoning_effort="default"), "fixture-key", transport=httpx.MockTransport(handler))
    with pytest.raises(ProviderResponseError) as raised:
        client.generate("system", "user")
    assert raised.value.kind == kind
    assert "private-" not in str(raised.value)
    assert len(calls) == 1


@pytest.mark.parametrize("mode", ["chat_completions", "responses"])
def test_null_error_does_not_reject_success(mode):
    def handler(request):
        return httpx.Response(200, json={"error": None, "output_text": "complete",
            "choices": [{"message": {"content": "complete"}}]})

    client = OpenAICompatibleClient(ProviderSettings(provider_name="fixture",
        base_url="https://fixture.invalid/v1", api_mode=mode, model="fixture-model",
        reasoning_effort="default"), "fixture-key", transport=httpx.MockTransport(handler))
    assert client.generate("system", "user").text == "complete"
