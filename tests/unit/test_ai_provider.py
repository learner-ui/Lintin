from __future__ import annotations

import json

import httpx
import pytest

from podcast_news_lab.ai_provider import (
    OpenAICompatibleClient,
    ProviderOutputLimit,
    ProviderSettings,
    extract_json_object,
    normalize_base_url,
)


def test_normalize_base_url_accepts_local_http_and_requires_remote_https() -> None:
    assert (
        normalize_base_url("http://127.0.0.1:11434/v1/chat/completions")
        == "http://127.0.0.1:11434/v1"
    )
    assert normalize_base_url("https://example.com/openai/v1/responses") == (
        "https://example.com/openai/v1"
    )
    with pytest.raises(ValueError, match="HTTPS"):
        normalize_base_url("http://example.com/v1")


@pytest.mark.parametrize("host", ["172.20.10.2", "192.168.1.20", "10.0.0.8", "[fd00::1]"])
def test_provider_accepts_explicit_lan_http(host: str) -> None:
    assert normalize_base_url(f"http://{host}:8319/v1") == f"http://{host}:8319/v1"


@pytest.mark.parametrize("host", ["8.8.8.8", "172.32.0.1", "169.254.169.254", "0.0.0.0"])
def test_provider_does_not_expand_http_to_public_or_special_addresses(host: str) -> None:
    with pytest.raises(ValueError, match="HTTPS"):
        normalize_base_url(f"http://{host}/v1")


def test_local_cli_proxy_api_uses_single_v1_prefix_and_ordinary_bearer_key() -> None:
    requests: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append((request.url.path, request.headers.get("authorization", "")))
        return httpx.Response(200, json={"data": [{"id": "local-cpa-model"}]})

    client = OpenAICompatibleClient(
        ProviderSettings(
            provider_name="CPA / CLIProxyAPI",
            base_url="http://127.0.0.1:8317/v1",
            api_mode="chat_completions",
            model="local-cpa-model",
            reasoning_effort="default",
        ),
        "ordinary-cpa-api-key",
        transport=httpx.MockTransport(handler),
    )

    assert client.list_models() == ["local-cpa-model"]
    assert requests == [("/v1/models", "Bearer ordinary-cpa-api-key")]


def test_auto_mode_falls_back_from_responses_to_chat_completions() -> None:
    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        if request.url.path.endswith("/responses"):
            return httpx.Response(404, json={"error": "unsupported endpoint"})
        payload = json.loads(request.content)
        if "reasoning_effort" in payload:
            assert payload["reasoning_effort"] == "low"
            return httpx.Response(400, json={"error": "reasoning_effort is unsupported"})
        return httpx.Response(
            200,
            json={
                "id": "chat-1",
                "choices": [{"message": {"content": "兼容模式正常"}}],
                "usage": {"total_tokens": 12},
            },
        )

    client = OpenAICompatibleClient(
        ProviderSettings(
            provider_name="Test",
            base_url="https://provider.example/v1",
            api_mode="auto",
            model="model-a",
            reasoning_effort="low",
        ),
        "key",
        transport=httpx.MockTransport(handler),
    )

    result = client.generate("system", "user")

    assert result.mode == "chat_completions"
    assert result.text == "兼容模式正常"
    assert result.usage["_compatibility_fallbacks"] == ["reasoning_effort"]
    assert paths == ["/v1/responses", "/v1/chat/completions", "/v1/chat/completions"]


def test_extract_json_object_handles_fenced_provider_output() -> None:
    assert extract_json_object('```json\n{"status":"ok"}\n```') == {"status": "ok"}


@pytest.mark.parametrize(
    "response",
    [
        "Here is the result:\n{\"status\":\"ok\"}\nThat is all.",
        "\ufeff{\"status\":\"ok\"}",
        "Example {not valid JSON}; actual result: {\"status\":\"ok\"}",
    ],
)
def test_extract_json_object_accepts_complete_object_with_wrapping_text(response: str) -> None:
    assert extract_json_object(response) == {"status": "ok"}


@pytest.mark.parametrize(
    "response",
    [
        '{"outer":{"inner":1}',
        '{"status":"ok",}',
        '[{"status":"ok"}]',
    ],
)
def test_extract_json_object_rejects_incomplete_or_non_object_json(response: str) -> None:
    with pytest.raises(ValueError):
        extract_json_object(response)


def test_openai_compatible_client_context_closes_http_pool() -> None:
    with OpenAICompatibleClient(
        ProviderSettings(
            provider_name="Test",
            base_url="https://provider.example/v1",
            api_mode="responses",
            model="model-a",
            reasoning_effort="default",
        ),
        "key",
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(200, json={"data": []})
        ),
    ) as client:
        assert client.list_models() == []
        assert client.client.is_closed is False

    assert client.client.is_closed is True


def test_chat_completions_stream_collects_sse_chunks() -> None:
    requests: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        chunks = [
            {"id": "chat-stream-1", "choices": [{"delta": {"content": '{"status":'}}]},
            {
                "id": "chat-stream-1",
                "choices": [{"delta": {"content": '"ok"}'}}],
                "usage": {"total_tokens": 18},
            },
        ]
        body = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks)
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=(body + "data: [DONE]\n\n").encode(),
        )

    client = OpenAICompatibleClient(
        ProviderSettings(
            provider_name="Test",
            base_url="https://provider.example/v1",
            api_mode="chat_completions",
            model="model-a",
            reasoning_effort="default",
        ),
        "key",
        transport=httpx.MockTransport(handler),
    )

    result = client.generate("system", "user", json_output=True, stream=True)

    assert result.mode == "chat_completions_stream"
    assert result.text == '{"status":"ok"}'
    assert result.usage == {"total_tokens": 18}
    assert requests[0]["stream"] is True
    assert requests[0]["response_format"] == {"type": "json_object"}


@pytest.mark.parametrize("mode", ["chat_completions", "responses"])
def test_stream_delivers_deltas_before_reading_next_provider_chunk(mode: str) -> None:
    deltas: list[str] = []

    class Chunks(httpx.SyncByteStream):
        def __iter__(self):
            if mode == "responses":
                first = {"type": "response.output_text.delta", "delta": "第一段"}
                second = {"type": "response.output_text.delta", "delta": "第二段"}
                final = {"type": "response.completed", "response": {
                    "id": "stream-1", "usage": {"total_tokens": 8},
                }}
            else:
                first = {"id": "stream-1", "choices": [{"delta": {"content": "第一段"}}]}
                second = {"choices": [{"delta": {"content": "第二段"}}]}
                final = {"choices": [], "usage": {"total_tokens": 8}}
            yield f"data: {json.dumps(first)}\n\n".encode()
            assert deltas == ["第一段"]
            yield f"data: {json.dumps(second)}\n\n".encode()
            assert deltas == ["第一段", "第二段"]
            yield f"data: {json.dumps(final)}\n\ndata: [DONE]\n\n".encode()

    def handler(request: httpx.Request) -> httpx.Response:
        assert json.loads(request.content)["stream"] is True
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=Chunks())

    with OpenAICompatibleClient(
        ProviderSettings("Test", "https://provider.example/v1", mode, "model", "default"),
        "test-key", transport=httpx.MockTransport(handler),
    ) as client:
        result = client.generate("system", "user", on_delta=deltas.append)
    assert result.text == "第一段第二段"
    assert result.usage == {"total_tokens": 8}


def test_stream_callback_cancellation_does_not_retry_or_return_success() -> None:
    requests = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200, content=b'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'
        )

    def cancel(_: str) -> None:
        raise InterruptedError("cancelled")

    with OpenAICompatibleClient(
        ProviderSettings(
            "Test", "https://provider.example/v1", "chat_completions", "model", "default"
        ),
        "test-key", transport=httpx.MockTransport(handler),
    ) as client, pytest.raises(InterruptedError):
        client.generate("system", "user", on_delta=cancel)
    assert len(requests) == 1


def test_chat_completions_retries_an_empty_success_response() -> None:
    attempts = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(200, json={"choices": [{"message": {"content": ""}}]})
        return httpx.Response(
            200,
            json={
                "id": "chat-retry-1",
                "choices": [{"message": {"content": "重试成功"}}],
                "usage": {"total_tokens": 9},
            },
        )

    client = OpenAICompatibleClient(
        ProviderSettings(
            provider_name="Test",
            base_url="https://provider.example/v1",
            api_mode="chat_completions",
            model="model-a",
            reasoning_effort="default",
        ),
        "key",
        transport=httpx.MockTransport(handler),
    )

    result = client.generate("system", "user")

    assert result.text == "重试成功"
    assert result.usage["_empty_content_retries"] == 1
    assert attempts == 2


def test_chat_completions_stream_retries_when_the_stream_has_no_content() -> None:
    attempts = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        content = "" if attempts == 1 else "流式重试成功"
        chunk = {"id": "stream-retry-1", "choices": [{"delta": {"content": content}}]}
        body = f"data: {json.dumps(chunk, ensure_ascii=False)}\n\ndata: [DONE]\n\n"
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=body.encode(),
        )

    client = OpenAICompatibleClient(
        ProviderSettings(
            provider_name="Test",
            base_url="https://provider.example/v1",
            api_mode="chat_completions",
            model="model-a",
            reasoning_effort="default",
        ),
        "key",
        transport=httpx.MockTransport(handler),
    )

    result = client.generate("system", "user", stream=True)

    assert result.text == "流式重试成功"
    assert result.usage["_empty_content_retries"] == 1
    assert attempts == 2


@pytest.mark.parametrize("mode", ["responses", "chat_completions"])
def test_nonstream_truncation_rejects_even_valid_json_content(mode):
    calls = []

    def handler(request):
        calls.append(request)
        payload = (
            {"status": "incomplete", "output_text": '{"valid":true}'}
            if mode == "responses"
            else {"choices": [
                {"finish_reason": "length", "message": {"content": '{"valid":true}'}}
            ]}
        )
        return httpx.Response(200, json=payload)

    client = OpenAICompatibleClient(
        ProviderSettings("Fixture", "https://provider.example/v1", mode, "model", "default"),
        "fixture-key", transport=httpx.MockTransport(handler),
    )
    with pytest.raises(ValueError, match="before completion"):
        client.generate("rules", "source", json_output=True)
    assert len(calls) == 1


def test_chat_stream_without_callback_requires_terminal_event():
    event = {"choices": [{"delta": {"content": '{"valid":true}'}}]}
    client = OpenAICompatibleClient(
        ProviderSettings(
            "Fixture", "https://provider.example/v1", "chat_completions", "model", "default"
        ),
        "fixture-key", transport=httpx.MockTransport(lambda _: httpx.Response(
            200, headers={"content-type": "text/event-stream"},
            text="data: " + json.dumps(event) + "\n\n",
        )),
    )
    with pytest.raises(ValueError, match="before completion"):
        client.generate("rules", "source", json_output=True, stream=True)


def _client(handler, *, mode: str, effort: str = "default") -> OpenAICompatibleClient:
    return OpenAICompatibleClient(
        ProviderSettings("Test", "https://provider.example/v1", mode, "model-a", effort),
        "key",
        transport=httpx.MockTransport(handler),
    )


def _responses_events(text: str) -> bytes:
    events = [
        {"type": "response.output_text.delta", "delta": text},
        {"type": "response.completed", "response": {"id": "r1", "usage": {"total_tokens": 9}}},
    ]
    return "".join(f"data: {json.dumps(event)}\n\n" for event in events).encode()


def test_long_generations_stream_in_responses_mode_with_json_output() -> None:
    requests: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, content=_responses_events("{}")
        )

    result = _client(handler, mode="auto").generate("s", "u", json_output=True, stream=True)
    assert result.mode == "responses_stream" and result.text == "{}"
    assert requests[0]["stream"] is True
    assert requests[0]["text"] == {"format": {"type": "json_object"}}


def test_a_gateway_that_ignores_stream_still_answers() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"id": "r2", "output_text": "完整回答"})

    result = _client(handler, mode="responses").generate("s", "u", stream=True)
    assert result.text == "完整回答"


@pytest.mark.parametrize("mode", ["responses", "chat_completions"])
def test_effort_none_switches_thinking_off_and_drops_it_where_rejected(mode: str) -> None:
    requests: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        requests.append(payload)
        if payload.get("enable_thinking") is False and len(requests) == 1:
            return httpx.Response(400, json={"error": {"message": "unknown field"}})
        if mode == "responses":
            return httpx.Response(
                200, headers={"content-type": "text/event-stream"}, content=_responses_events("ok")
            )
        chunk = json.dumps({"choices": [{"delta": {"content": "ok"}}]})
        body = f"data: {chunk}\n\ndata: [DONE]\n\n".encode()
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body)

    result = _client(handler, mode=mode, effort="none").generate("s", "u", stream=True)
    assert result.text == "ok"
    assert requests[0]["enable_thinking"] is False, "DashScope-style thinking switch is sent"
    assert "enable_thinking" not in requests[1], "a provider that rejects it gets the retry"
    assert len(requests) == 2


def _sse(*events: dict[str, object]) -> bytes:
    return "".join(f"data: {json.dumps(event)}\n\n" for event in events).encode()


def test_a_long_answer_asks_for_room_and_drops_the_field_where_rejected() -> None:
    requests: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        requests.append(payload)
        if len(requests) == 1:
            return httpx.Response(400, json={"error": {"message": "unknown field"}})
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, content=_responses_events("{}")
        )

    result = _client(handler, mode="auto").generate(
        "s", "u", json_output=True, stream=True, max_output_tokens=32768
    )
    assert result.text == "{}"
    assert requests[0]["max_output_tokens"] == 32768
    assert "max_output_tokens" not in requests[1]
    assert "max_output_tokens" in result.usage["_compatibility_fallbacks"]


def test_a_request_without_a_budget_sends_none() -> None:
    requests: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(200, json={"id": "r", "output_text": "ok"})

    _client(handler, mode="responses").generate("s", "u")
    assert "max_output_tokens" not in requests[0]


def test_an_answer_stopped_by_the_output_limit_says_so() -> None:
    # DashScope's Responses API stops at 8192 tokens by default (measured 2026-10-30).
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=_sse(
            {"type": "response.output_text.delta", "delta": '{"summary": "'},
            {"type": "response.incomplete", "response": {
                "status": "incomplete",
                "incomplete_details": {"reason": "max_output_tokens"},
                "usage": {"output_tokens": 8192},
            }},
        ))

    with pytest.raises(ProviderOutputLimit, match="output token limit \\(max_output_tokens\\)"):
        _client(handler, mode="auto").generate("s", "u", json_output=True, stream=True)


def test_a_failed_stream_keeps_the_provider_reason() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=_sse(
            {"type": "response.output_text.delta", "delta": "部分"},
            {"type": "error", "code": "data_inspection_failed", "message": "Output may be unsafe"},
        ))

    with pytest.raises(ValueError) as caught:
        _client(handler, mode="auto").generate("s", "u", stream=True)
    assert not isinstance(caught.value, ProviderOutputLimit)
    assert "data_inspection_failed: Output may be unsafe" in str(caught.value)
