from __future__ import annotations

import ipaddress
import json
import os
import re
import shutil
import subprocess
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import urlsplit, urlunsplit

import httpx

from podcast_news_lab.provider_error_envelope import reject_provider_error


class SecretStore(Protocol):
    def get(self, account: str = "default") -> str | None: ...

    def set(self, value: str, account: str = "default") -> None: ...

    def delete(self, account: str = "default") -> None: ...


class MacKeychainSecretStore:
    """Keep provider credentials out of SQLite and API responses."""

    def __init__(self, fallback_path: Path, service: str = "podcast-news-lab.ai-provider") -> None:
        self.fallback_path = fallback_path
        self.service = service

    def _fallback_for(self, account: str) -> Path:
        if account == "default":
            return self.fallback_path
        safe_account = re.sub(r"[^A-Za-z0-9._-]+", "-", account).strip("-")
        return self.fallback_path.with_name(
            f"{self.fallback_path.stem}-{safe_account}{self.fallback_path.suffix}"
        )

    @property
    def _has_keychain(self) -> bool:
        return shutil.which("security") is not None

    def get(self, account: str = "default") -> str | None:
        env_value = os.environ.get("PNLAB_AI_API_KEY", "").strip() if account == "default" else ""
        if env_value:
            return env_value
        if self._has_keychain:
            result = subprocess.run(
                [
                    "security",
                    "find-generic-password",
                    "-a",
                    account,
                    "-s",
                    self.service,
                    "-w",
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            if result.returncode == 0 and result.stdout.strip():
                return result.stdout.strip()
        fallback_path = self._fallback_for(account)
        if fallback_path.is_file():
            return fallback_path.read_text(encoding="utf-8").strip() or None
        return None

    def set(self, value: str, account: str = "default") -> None:
        value = value.strip()
        if not value:
            raise ValueError("API key must not be empty")
        if self._has_keychain:
            result = subprocess.run(
                [
                    "security",
                    "add-generic-password",
                    "-a",
                    account,
                    "-s",
                    self.service,
                    "-w",
                    value,
                    "-U",
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            if result.returncode != 0:
                raise RuntimeError(result.stderr.strip() or "Could not save API key to Keychain")
            return
        fallback_path = self._fallback_for(account)
        fallback_path.parent.mkdir(parents=True, exist_ok=True)
        fallback_path.write_text(value + "\n", encoding="utf-8")
        fallback_path.chmod(0o600)

    def delete(self, account: str = "default") -> None:
        if self._has_keychain:
            subprocess.run(
                [
                    "security",
                    "delete-generic-password",
                    "-a",
                    account,
                    "-s",
                    self.service,
                ],
                capture_output=True,
                text=True,
                check=False,
            )
        fallback_path = self._fallback_for(account)
        if fallback_path.is_file():
            fallback_path.unlink()


class MemorySecretStore:
    """Test-only in-memory credential store."""

    def __init__(self, value: str | None = None) -> None:
        self.values = {"default": value} if value else {}

    def get(self, account: str = "default") -> str | None:
        return self.values.get(account)

    def set(self, value: str, account: str = "default") -> None:
        self.values[account] = value.strip()

    def delete(self, account: str = "default") -> None:
        self.values.pop(account, None)


def normalize_base_url(value: str) -> str:
    value = value.strip().rstrip("/")
    if not value:
        raise ValueError("API URL is required")
    parsed = urlsplit(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("API URL must be an absolute http(s) URL")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("API URL must not contain credentials, query parameters, or fragments")
    host = (parsed.hostname or "").lower()
    local_http = host in {"localhost", "127.0.0.1", "::1"}
    try:
        address = ipaddress.ip_address(host)
        local_http = local_http or any(
            address in ipaddress.ip_network(network)
            for network in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7")
        )
    except ValueError:
        pass
    if parsed.scheme == "http" and not local_http:
        raise ValueError("Public providers must use HTTPS; HTTP requires a loopback or LAN IP")
    path = parsed.path.rstrip("/")
    for suffix in ("/chat/completions", "/responses", "/models"):
        if path.endswith(suffix):
            path = path[: -len(suffix)]
            break
    return urlunsplit((parsed.scheme, parsed.netloc, path, "", "")).rstrip("/")


def extract_json_object(value: str) -> dict[str, Any]:
    text = value.strip().lstrip("\ufeff")
    if not text:
        raise ValueError("Model did not return a JSON object")

    # A provider may wrap a complete object in a markdown fence or short
    # explanatory prose. Scan only balanced object spans; never repair a
    # dangling brace, trailing comma, or malformed string.
    candidates: list[str] = []
    fence_pattern = re.compile(r"```(?:json)?\s*(.*?)```", re.IGNORECASE | re.DOTALL)
    candidates.extend(match.group(1).strip() for match in fence_pattern.finditer(text))
    candidates.append(text)

    for candidate in candidates:
        if candidate.startswith("["):
            try:
                json.loads(candidate)
            except json.JSONDecodeError:
                pass
            else:
                raise ValueError("Model response must be a JSON object")
        for start, end in _balanced_object_spans(candidate):
            fragment = candidate[start:end]
            try:
                parsed = json.loads(fragment)
            except json.JSONDecodeError:
                continue
            if isinstance(parsed, dict):
                return parsed

    raise ValueError("Model did not return a valid JSON object")


def _balanced_object_spans(value: str) -> list[tuple[int, int]]:
    """Find complete JSON-like object spans without accepting nested truncation."""

    spans: list[tuple[int, int]] = []
    start: int | None = None
    depth = 0
    in_string = False
    escaped = False
    for index, char in enumerate(value):
        if start is None:
            if char == "{":
                start, depth = index, 1
            continue
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                spans.append((start, index + 1))
                start = None
            elif depth < 0:
                start, depth = None, 0
    return spans


@dataclass(frozen=True)
class ProviderSettings:
    provider_name: str
    base_url: str
    api_mode: str
    model: str
    reasoning_effort: str


@dataclass(frozen=True)
class AIResult:
    text: str
    mode: str
    usage: dict[str, Any]
    response_id: str | None


class _EmptyProviderContent(ValueError):
    """A successful provider response that contains no assistant content."""


class ProviderOutputLimit(ValueError):
    """The answer stopped at the provider's output-token limit; the same request stops at the
    same place, so it is not worth retrying."""


_OUTPUT_LIMIT_REASONS = frozenset({"max_output_tokens", "max_tokens", "length"})


def _stopped_early(item: dict[str, Any], data: dict[str, Any]) -> ValueError:
    """Name why a Responses answer stopped, keeping the provider's reason: an unnamed failure
    hid DashScope's 8192-token default for two-hour episodes (2026-10-30)."""
    details = item.get("incomplete_details")
    reason = str(details.get("reason") or "") if isinstance(details, dict) else ""
    if reason in _OUTPUT_LIMIT_REASONS:
        return ProviderOutputLimit(_output_limit_message(reason))
    error = next(
        (value for value in (item.get("error"), data.get("error")) if isinstance(value, dict)),
        data,
    )
    code = reason or str(error.get("code") or "")[:80]
    detail = ": ".join(part for part in (code, str(error.get("message") or "")[:200]) if part)
    suffix = f" ({detail})" if detail else ""
    return ValueError(f"Provider response ended before completion{suffix}")


def _output_limit_message(reason: str) -> str:
    return f"Provider response ended before completion: output token limit ({reason})"


class OpenAICompatibleClient:
    _EMPTY_CONTENT_RETRIES = 1
    _EMPTY_CONTENT_RETRY_DELAY_SECONDS = 0.5

    def __init__(
        self,
        settings: ProviderSettings,
        api_key: str,
        *,
        timeout_seconds: float = 120.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.settings = settings
        self.base_url = normalize_base_url(settings.base_url)
        self.headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        self.client = httpx.Client(
            timeout=httpx.Timeout(timeout_seconds, connect=15.0),
            transport=transport,
            follow_redirects=False,
        )

    def close(self) -> None:
        self.client.close()

    def __enter__(self) -> OpenAICompatibleClient:
        return self

    def __exit__(self, exc_type: object, exc_value: object, traceback: object) -> None:
        self.close()

    def list_models(self) -> list[str]:
        response = self.client.get(f"{self.base_url}/models", headers=self.headers)
        self._raise(response)
        payload = response.json()
        items = payload.get("data", []) if isinstance(payload, dict) else []
        return sorted(
            {str(item.get("id")) for item in items if isinstance(item, dict) and item.get("id")}
        )

    def generate(
        self,
        system: str,
        user: str,
        *,
        json_output: bool = False,
        stream: bool = False,
        on_delta: Callable[[str], None] | None = None,
        max_output_tokens: int | None = None,
    ) -> AIResult:
        """``max_output_tokens`` matters on the Responses API, where DashScope otherwise stops
        at 8192 tokens; Chat Completions there and elsewhere default to the model maximum."""
        mode = self.settings.api_mode
        # Streaming keeps a long generation alive: the read timeout restarts on every event,
        # so a slow but progressing answer is never cut off (2026-10-30, 240 s timeouts).
        if (on_delta is not None or stream) and mode != "chat_completions":
            try:
                return self._responses_stream(
                    system,
                    user,
                    on_delta,
                    json_output=json_output,
                    max_output_tokens=max_output_tokens,
                )
            except httpx.HTTPStatusError as exc:
                if mode != "auto" or exc.response.status_code not in {400, 404, 405, 422}:
                    raise
                return self._chat(
                    system, user, json_output=json_output, stream=True, on_delta=on_delta
                )
        if mode == "responses":
            return self._responses(
                system, user, json_output=json_output, max_output_tokens=max_output_tokens
            )
        if mode == "chat_completions":
            return self._chat(
                system, user, json_output=json_output, stream=stream, on_delta=on_delta
            )
        try:
            return self._responses(
                system, user, json_output=json_output, max_output_tokens=max_output_tokens
            )
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code not in {400, 404, 405, 422}:
                raise
            return self._chat(system, user, json_output=json_output, stream=stream)

    def _reasoning_payload(self) -> dict[str, Any]:
        effort = self.settings.reasoning_effort
        return {} if effort == "default" else {"reasoning": {"effort": effort}}

    def _thinking_payload(self) -> dict[str, Any]:
        """"none" also switches off hybrid thinking on providers that honour
        ``enable_thinking`` (DashScope/Qwen, DeepSeek there): measured 4.9 s against 31-40 s
        for the same cleanup excerpt. Providers that reject it lose it via the fallbacks."""
        return {"enable_thinking": False} if self.settings.reasoning_effort == "none" else {}

    def _responses(
        self,
        system: str,
        user: str,
        *,
        json_output: bool,
        max_output_tokens: int | None = None,
    ) -> AIResult:
        payload: dict[str, Any] = {
            "model": self.settings.model,
            "instructions": system,
            "input": user,
            "store": False,
            **self._reasoning_payload(),
            **self._thinking_payload(),
        }
        if json_output:
            payload["text"] = {"format": {"type": "json_object"}}
        if max_output_tokens:
            payload["max_output_tokens"] = max_output_tokens
        response = self.client.post(
            f"{self.base_url}/responses", headers=self.headers, json=payload
        )
        compatibility_fallbacks: list[str] = []
        if response.status_code in {400, 422} and (
            "text" in payload
            or "reasoning" in payload
            or "enable_thinking" in payload
            or "max_output_tokens" in payload
        ):
            if "text" in payload:
                compatibility_fallbacks.append("text.format")
                payload.pop("text", None)
            if "reasoning" in payload:
                compatibility_fallbacks.append("reasoning.effort")
                payload.pop("reasoning", None)
            if "enable_thinking" in payload:
                compatibility_fallbacks.append("enable_thinking")
                payload.pop("enable_thinking", None)
            if "max_output_tokens" in payload:
                compatibility_fallbacks.append("max_output_tokens")
                payload.pop("max_output_tokens", None)
            response = self.client.post(
                f"{self.base_url}/responses", headers=self.headers, json=payload
            )
        self._raise(response)
        result = self._responses_result(response.json())
        if compatibility_fallbacks:
            result.usage["_compatibility_fallbacks"] = compatibility_fallbacks
        return result

    @staticmethod
    def _responses_result(data: dict[str, Any]) -> AIResult:
        """A complete (non-streamed) Responses body."""
        reject_provider_error(data)
        if data.get("status") == "incomplete":
            raise _stopped_early(data, data)
        text = str(data.get("output_text") or "")
        if not text:
            chunks: list[str] = []
            for item in data.get("output", []):
                if not isinstance(item, dict) or item.get("type") != "message":
                    continue
                for part in item.get("content", []):
                    if isinstance(part, dict) and part.get("type") in {"output_text", "text"}:
                        chunks.append(str(part.get("text") or ""))
            text = "".join(chunks)
        if not text:
            raise ValueError("Provider returned no output text")
        return AIResult(text, "responses", dict(data.get("usage") or {}), data.get("id"))

    def _chat(
        self,
        system: str,
        user: str,
        *,
        json_output: bool,
        stream: bool = False,
        on_delta: Callable[[str], None] | None = None,
    ) -> AIResult:
        payload: dict[str, Any] = {
            "model": self.settings.model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
        }
        effort = self.settings.reasoning_effort
        if effort != "default":
            payload["reasoning_effort"] = effort
        payload.update(self._thinking_payload())
        if json_output:
            payload["response_format"] = {"type": "json_object"}
        if stream or on_delta is not None:
            payload["stream"] = True
            if on_delta is not None:
                payload["stream_options"] = {"include_usage": True}
            return self._chat_stream(payload, on_delta=on_delta)
        compatibility_fallbacks: list[str] = []
        for attempt in range(self._EMPTY_CONTENT_RETRIES + 1):
            response = self.client.post(
                f"{self.base_url}/chat/completions", headers=self.headers, json=payload
            )
            if response.status_code in {400, 422} and (
                "response_format" in payload
                or "reasoning_effort" in payload
                or "enable_thinking" in payload
            ):
                if "response_format" in payload:
                    compatibility_fallbacks.append("response_format")
                    payload.pop("response_format", None)
                if "reasoning_effort" in payload:
                    compatibility_fallbacks.append("reasoning_effort")
                    payload.pop("reasoning_effort", None)
                if "enable_thinking" in payload:
                    compatibility_fallbacks.append("enable_thinking")
                    payload.pop("enable_thinking", None)
                response = self.client.post(
                    f"{self.base_url}/chat/completions", headers=self.headers, json=payload
                )
            self._raise(response)
            data = response.json()
            reject_provider_error(data)
            choices = data.get("choices") or []
            if choices and choices[0].get("finish_reason") == "length":
                raise ProviderOutputLimit(_output_limit_message("length"))
            if choices and choices[0].get("finish_reason") == "content_filter":
                raise ValueError("Provider response ended before completion")
            message = choices[0].get("message", {}) if choices else {}
            content = message.get("content") if isinstance(message, dict) else None
            if isinstance(content, list):
                content = "".join(
                    str(part.get("text") or "") for part in content if isinstance(part, dict)
                )
            if isinstance(content, str) and content.strip():
                usage = dict(data.get("usage") or {})
                if compatibility_fallbacks:
                    usage["_compatibility_fallbacks"] = compatibility_fallbacks
                if attempt:
                    usage["_empty_content_retries"] = attempt
                return AIResult(content, "chat_completions", usage, data.get("id"))
            if attempt >= self._EMPTY_CONTENT_RETRIES:
                raise _EmptyProviderContent("Provider returned no message content")
            time.sleep(self._EMPTY_CONTENT_RETRY_DELAY_SECONDS)
        raise AssertionError("empty-content retry loop must return or raise")

    def _chat_stream(
        self, payload: dict[str, Any], *, on_delta: Callable[[str], None] | None = None
    ) -> AIResult:
        compatibility_fallbacks: list[str] = []
        for attempt in range(self._EMPTY_CONTENT_RETRIES + 1):
            try:
                result = self._chat_stream_once(payload, on_delta=on_delta)
            except httpx.HTTPStatusError as exc:
                if exc.response.status_code not in {400, 422} or not (
                    "response_format" in payload
                    or "reasoning_effort" in payload
                    or "enable_thinking" in payload
                    or "stream_options" in payload
                ):
                    raise
                if "response_format" in payload:
                    compatibility_fallbacks.append("response_format")
                    payload.pop("response_format", None)
                if "reasoning_effort" in payload:
                    compatibility_fallbacks.append("reasoning_effort")
                    payload.pop("reasoning_effort", None)
                if "enable_thinking" in payload:
                    compatibility_fallbacks.append("enable_thinking")
                    payload.pop("enable_thinking", None)
                if "stream_options" in payload:
                    compatibility_fallbacks.append("stream_options")
                    payload.pop("stream_options", None)
                result = self._chat_stream_once(payload, on_delta=on_delta)
            except _EmptyProviderContent:
                if attempt >= self._EMPTY_CONTENT_RETRIES:
                    raise
                time.sleep(self._EMPTY_CONTENT_RETRY_DELAY_SECONDS)
                continue
            if compatibility_fallbacks:
                result.usage["_compatibility_fallbacks"] = compatibility_fallbacks
            if attempt:
                result.usage["_empty_content_retries"] = attempt
            return result
        raise AssertionError("empty-content stream retry loop must return or raise")

    @staticmethod
    def _chat_completion_result(data: dict[str, Any]) -> AIResult:
        """A complete (non-streamed) chat completion body."""
        reject_provider_error(data)
        choices = data.get("choices") or []
        if choices and choices[0].get("finish_reason") == "length":
            raise ProviderOutputLimit(_output_limit_message("length"))
        if choices and choices[0].get("finish_reason") == "content_filter":
            raise ValueError("Provider response ended before completion")
        message = choices[0].get("message", {}) if choices else {}
        content = message.get("content") if isinstance(message, dict) else None
        if isinstance(content, list):
            content = "".join(
                str(part.get("text") or "") for part in content if isinstance(part, dict)
            )
        if not isinstance(content, str) or not content.strip():
            raise _EmptyProviderContent("Provider returned no message content")
        return AIResult(content, "chat_completions", dict(data.get("usage") or {}), data.get("id"))

    def _chat_stream_once(
        self, payload: dict[str, Any], *, on_delta: Callable[[str], None] | None = None
    ) -> AIResult:
        chunks: list[str] = []
        usage: dict[str, Any] = {}
        response_id: str | None = None
        completed = False
        with self.client.stream(
            "POST",
            f"{self.base_url}/chat/completions",
            headers=self.headers,
            json=payload,
        ) as response:
            self._raise(response)
            if response.headers.get("content-type", "").startswith("application/json"):
                # A gateway that ignores "stream" answers with one whole completion.
                response.read()
                return self._chat_completion_result(response.json())
            for line in response.iter_lines():
                line = line.strip()
                if not line or line.startswith(":") or line.startswith("event:"):
                    continue
                data_text = line[5:].strip() if line.startswith("data:") else line
                if data_text == "[DONE]":
                    completed = True
                    break
                try:
                    data = json.loads(data_text)
                except json.JSONDecodeError:
                    continue
                if not isinstance(data, dict):
                    continue
                if data.get("error"):
                    raise RuntimeError(f"Provider stream failed: {data['error']}")
                response_id = response_id or data.get("id")
                if isinstance(data.get("usage"), dict):
                    usage.update(data["usage"])
                choices = data.get("choices") or []
                if not choices or not isinstance(choices[0], dict):
                    continue
                finish_reason = choices[0].get("finish_reason")
                if finish_reason == "length":
                    raise ProviderOutputLimit(_output_limit_message("length"))
                if finish_reason == "content_filter":
                    raise ValueError("Provider stream ended before a complete answer")
                if finish_reason == "stop":
                    completed = True
                message = choices[0].get("delta") or choices[0].get("message") or {}
                if not isinstance(message, dict):
                    continue
                content = message.get("content")
                if isinstance(content, list):
                    content = "".join(
                        str(part.get("text") or "") for part in content if isinstance(part, dict)
                    )
                if content:
                    chunks.append(str(content))
                    if on_delta is not None:
                        on_delta(str(content))
        if not chunks:
            raise _EmptyProviderContent("Provider returned no streamed message content")
        if not completed:
            raise ValueError("Provider stream ended before completion")
        return AIResult("".join(chunks), "chat_completions_stream", usage, response_id)

    def _responses_stream(
        self,
        system: str,
        user: str,
        on_delta: Callable[[str], None] | None = None,
        *,
        json_output: bool = False,
        max_output_tokens: int | None = None,
    ) -> AIResult:
        payload: dict[str, Any] = {
            "model": self.settings.model,
            "instructions": system,
            "input": user,
            "store": False,
            "stream": True,
            **self._reasoning_payload(),
            **self._thinking_payload(),
        }
        if json_output:
            payload["text"] = {"format": {"type": "json_object"}}
        if max_output_tokens:
            payload["max_output_tokens"] = max_output_tokens
        try:
            return self._responses_stream_once(payload, on_delta)
        except httpx.HTTPStatusError as exc:
            optional = [
                key
                for key in ("text", "reasoning", "enable_thinking", "max_output_tokens")
                if key in payload
            ]
            if exc.response.status_code not in {400, 422} or not optional:
                raise
            for key in optional:
                payload.pop(key, None)
            result = self._responses_stream_once(payload, on_delta)
            result.usage["_compatibility_fallbacks"] = optional
            return result

    def _responses_stream_once(
        self, payload: dict[str, Any], on_delta: Callable[[str], None] | None
    ) -> AIResult:
        chunks: list[str] = []
        usage: dict[str, Any] = {}
        response_id: str | None = None
        completed = False
        with self.client.stream(
            "POST", f"{self.base_url}/responses", headers=self.headers, json=payload
        ) as response:
            self._raise(response)
            if response.headers.get("content-type", "").startswith("application/json"):
                # A gateway that ignores "stream" answers with the whole body at once.
                response.read()
                return self._responses_result(response.json())
            for line in response.iter_lines():
                if not line.startswith("data:"):
                    continue
                encoded = line[5:].strip()
                if encoded == "[DONE]":
                    break
                data = json.loads(encoded)
                event = data.get("type")
                if event in {"error", "response.failed", "response.incomplete"}:
                    item = data.get("response")
                    raise _stopped_early(item if isinstance(item, dict) else {}, data)
                if event == "response.output_text.delta":
                    delta = data.get("delta")
                    if isinstance(delta, str) and delta:
                        chunks.append(delta)
                        if on_delta is not None:
                            on_delta(delta)
                item = data.get("response") or {}
                response_id = response_id or item.get("id")
                if event == "response.completed":
                    completed = True
                    usage = dict(item.get("usage") or {})
                    break
        if not chunks or not completed:
            raise ValueError("Provider response stream ended before completion")
        return AIResult("".join(chunks), "responses_stream", usage, response_id)

    @staticmethod
    def _raise(response: httpx.Response) -> None:
        try:
            response.raise_for_status()
        except httpx.HTTPStatusError as exc:
            try:
                detail = response.text[:600].strip()
            except httpx.ResponseNotRead:
                detail = response.read().decode("utf-8", errors="replace")[:600].strip()
            if detail:
                exc.args = (f"{exc.args[0]}: {detail}",)
            raise
