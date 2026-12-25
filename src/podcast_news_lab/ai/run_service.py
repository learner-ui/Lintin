"""Audited LLM generation and AI run query application service."""

from __future__ import annotations

import hashlib
import json
import time
import uuid
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import httpx

from podcast_news_lab.ai.errors import AIRunNotFound
from podcast_news_lab.ai.provider_service import AIProviderService
from podcast_news_lab.ai.run_store import AIRunStore
from podcast_news_lab.ai_provider import OpenAICompatibleClient, extract_json_object
from podcast_news_lab.db import now_iso
from podcast_news_lab.provider_error_envelope import ProviderResponseError

# Mechanical tasks run without the model's "thinking": a faithful transcript cleanup needs no
# deliberation, and thinking made each packet take 155-240 s instead of about 30 s (2026-10-30).
NO_THINKING_TASKS = frozenset({"transcript.cleanup"})
CONNECT_RETRY_DELAY_SECONDS = 2.0
# Long tasks ask for room explicitly: DashScope's Responses API otherwise stops at 8192 output
# tokens, and a two-hour episode's knowledge needs more (2026-10-30). Only produced tokens bill.
LONG_TASK_MAX_OUTPUT_TOKENS = 32_768


def effective_reasoning_effort(task: str, configured: str) -> str:
    """The effort a task's request really uses; run audit and checkpoint reuse key on it."""
    return "none" if task in NO_THINKING_TASKS else configured


class AIRunService:
    def __init__(
        self,
        store: AIRunStore,
        providers: AIProviderService,
        data_root: Path,
        *,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.store = store
        self.providers = providers
        self.data_root = data_root
        self.transport = transport

    def run(
        self,
        *,
        task: str,
        system: str,
        user: str,
        audit_task: str | None = None,
        episode_id: int | None = None,
        question: str | None = None,
        citations: list[dict[str, Any]] | None = None,
        json_output: bool = False,
        provider_json_format: bool | None = None,
        require_enabled: bool = True,
        provider_id: int | None = None,
        prompt_version: str = "grounded-ai-v1",
        retrieval_run_id: str | None = None,
        output_validator: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
        on_delta: Callable[[str], None] | None = None,
    ) -> dict[str, Any]:
        persisted_task = audit_task or task
        configured = self.providers.configured(
            require_enabled=require_enabled,
            provider_id=provider_id,
        )
        run_id = uuid.uuid4().hex
        started_at = now_iso()
        input_sha256 = hashlib.sha256(f"{system}\n\n{user}".encode()).hexdigest()
        run_citations = citations or []
        self.store.start(
            run_id=run_id,
            task=persisted_task,
            episode_id=episode_id,
            question=question,
            input_sha256=input_sha256,
            # The audit records the effort actually used, not only the profile's.
            provider={
                **configured.profile,
                "reasoning_effort": effective_reasoning_effort(
                    task, str(configured.profile["reasoning_effort"])
                ),
            },
            prompt_version=prompt_version,
            citations=run_citations,
            retrieval_run_id=retrieval_run_id,
            started_at=started_at,
        )
        long_task = (
            task == "knowledge"
            or task.startswith("knowledge.")
            or task == "transcript.cleanup"
            or task.startswith("episode_translation_")
        )
        timeout_seconds = 240.0 if long_task else 120.0
        start = time.monotonic()
        first_delta_ms: int | None = None
        last_delta_ms: int | None = None
        delta_count = 0

        def forward_delta(delta: str) -> None:
            nonlocal first_delta_ms, last_delta_ms, delta_count
            if delta:
                last_delta_ms = round((time.monotonic() - start) * 1000)
                if first_delta_ms is None:
                    first_delta_ms = last_delta_ms
                delta_count += 1
            assert on_delta is not None
            on_delta(delta)

        clients: list[OpenAICompatibleClient] = []

        def generate(provider: Any) -> Any:
            settings = provider.settings
            effort = effective_reasoning_effort(task, settings.reasoning_effort)
            if effort != settings.reasoning_effort:
                settings = replace(settings, reasoning_effort=effort)
            client = OpenAICompatibleClient(
                settings,
                provider.api_key,
                timeout_seconds=timeout_seconds,
                transport=self.transport,
            )
            clients.append(client)
            return client.generate(
                system,
                user,
                json_output=json_output if provider_json_format is None else provider_json_format,
                # Long generations stream so the read timeout never cuts off a slow answer.
                stream=long_task,
                max_output_tokens=LONG_TASK_MAX_OUTPUT_TOKENS if long_task else None,
                **({"on_delta": forward_delta} if on_delta is not None else {}),
            )

        result = None
        try:
            try:
                result = generate(configured)
            except Exception as exc:
                # A rate-limited key rests and the request moves to the provider's next key,
                # once, unless part of the answer has already streamed to the user.
                rotate = getattr(self.providers, "after_rate_limit", None)
                retry = (
                    rotate(configured)
                    if rotate is not None and _rate_limited(exc) and delta_count == 0
                    else None
                )
                if retry is None and _never_connected(exc):
                    # The request never reached the provider, so nothing was billed: one
                    # short pause and a second attempt survives a network blip.
                    time.sleep(CONNECT_RETRY_DELAY_SECONDS)
                    retry = configured
                if retry is None:
                    raise
                configured = retry
                result = generate(configured)
            latency_ms = round((time.monotonic() - start) * 1000)
            if on_delta is not None:
                # Separate upstream wait from incremental delivery without buffering content.
                result.usage["_stream"] = {
                    "first_delta_ms": first_delta_ms,
                    "last_delta_ms": last_delta_ms,
                    "delta_count": delta_count,
                }
            output: str | dict[str, Any] = (
                extract_json_object(result.text) if json_output else result.text
            )
            if output_validator is not None:
                if not isinstance(output, dict):
                    raise ValueError("AI output is not a JSON object")
                output = output_validator(output)
            output_dir = self.data_root / "ai" / (str(episode_id) if episode_id else "library")
            output_dir.mkdir(parents=True, exist_ok=True)
            output_path = output_dir / f"{run_id}.{task}.json"
            output_payload = {
                "run_id": run_id,
                "task": task,
                "episode_id": episode_id,
                "provider": configured.profile["provider_name"],
                "provider_id": configured.profile["id"],
                "model": configured.profile["model"],
                "api_mode": result.mode,
                "reasoning_effort": effective_reasoning_effort(
                    task, str(configured.profile["reasoning_effort"])
                ),
                "prompt_version": prompt_version,
                "retrieval_run_id": retrieval_run_id,
                "input_sha256": input_sha256,
                "citations": run_citations,
                "output": output,
                "usage": result.usage,
                "response_id": result.response_id,
                "created_at": now_iso(),
            }
            output_path.write_text(
                json.dumps(output_payload, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            self.store.succeed(
                run_id,
                latency_ms=latency_ms,
                api_mode=result.mode,
                usage=result.usage,
                output=output,
                output_path=str(output_path),
            )
            return output_payload | {"latency_ms": latency_ms}
        except Exception as exc:
            response_path: str | None = None
            diagnostic_error = ""
            if result is not None:
                # Keep rejected model output separate from accepted artifacts. This
                # permits offline diagnosis/revalidation without buying another call.
                try:
                    directory = (
                        self.data_root / "ai" / (str(episode_id) if episode_id else "library")
                    )
                    directory.mkdir(parents=True, exist_ok=True)
                    path = directory / f"{run_id}.rejected-response.json"
                    with path.open("x", encoding="utf-8") as handle:
                        path.chmod(0o600)
                        json.dump(
                            {
                                "run_id": run_id,
                                "task": task,
                                "episode_id": episode_id,
                                "input_sha256": input_sha256,
                                "prompt_version": prompt_version,
                                "model": configured.profile["model"],
                                "api_mode": result.mode,
                                "response_text": result.text,
                                "usage": result.usage,
                                "accepted": False,
                            },
                            handle,
                            ensure_ascii=False,
                            indent=2,
                        )
                    response_path = str(path)
                except (OSError, TypeError, ValueError) as snapshot_error:
                    diagnostic_error = (
                        f"; rejected response snapshot failed: {type(snapshot_error).__name__}"
                    )
            self.store.fail(
                run_id,
                latency_ms=round((time.monotonic() - start) * 1000),
                error=str(exc) + diagnostic_error,
                response_path=response_path,
            )
            raise
        finally:
            for client in clients:
                client.close()

    def list_runs(self, *, limit: int, episode_id: int | None) -> list[dict[str, Any]]:
        return self.store.list(limit=limit, episode_id=episode_id)

    @staticmethod
    def _decoded(value: str | None, fallback: Any) -> Any:
        if not value:
            return fallback
        try:
            return json.loads(value)
        except (TypeError, json.JSONDecodeError):
            return fallback

    def get_run(self, run_id: str) -> dict[str, Any]:
        payload = self.store.get(run_id)
        if payload is None:
            raise AIRunNotFound("AI run not found")
        payload["usage"] = self._decoded(payload.pop("usage_json"), {})
        citations = self._decoded(payload.pop("citations_json"), [])
        if isinstance(citations, list):
            episode_ids = sorted(
                {
                    int(citation["episode_id"])
                    for citation in citations
                    if isinstance(citation, dict) and citation.get("episode_id") is not None
                }
            )
            image_by_episode = self.store.podcast_images(episode_ids)
            for citation in citations:
                if not isinstance(citation, dict) or citation.get("podcast_image_url"):
                    continue
                citation["podcast_image_url"] = image_by_episode.get(int(citation["episode_id"]))
        payload["citations"] = citations if isinstance(citations, list) else []
        payload["output"] = self._decoded(payload.pop("output_json"), None)
        return payload


def _rate_limited(exc: BaseException) -> bool:
    if isinstance(exc, httpx.HTTPStatusError):
        return exc.response.status_code == 429
    return isinstance(exc, ProviderResponseError) and exc.kind in {"rateLimited", "quota"}


def _never_connected(exc: BaseException) -> bool:
    return isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout))
