"""Explicitly confirmed generation over the current clip's transcript only."""

from collections.abc import Callable
from typing import Any

from podcast_news_lab.ai.run_service import AIRunService
from podcast_news_lab.library.clip_summary_contracts import summary_source, validate_clip_summary
from podcast_news_lab.library.clip_summary_store import ClipSummaryStore
from podcast_news_lab.prompts.clip import CLIP_SUMMARY_V1


class ClipSummaryService:
    def __init__(
        self,
        store: ClipSummaryStore,
        detail: Callable[[str], dict[str, Any]],
        runs: AIRunService,
        charge: Callable[[], Callable[[], None]] | None = None,
    ) -> None:
        """``charge`` (hosted) bills one summary and returns its refund; it runs before the
        claim so an empty balance fails first, and a summary that is not generated is refunded."""
        self.store, self.detail, self.runs = store, detail, runs
        self.charge = charge

    def state(self, clip_id: str) -> dict[str, Any]:
        clip = self.detail(clip_id)
        record = self.store.read(clip_id)
        if record is None:
            return {"status": "NOT_STARTED", "summary": None}
        _, fingerprint = summary_source(clip)
        stale = record["input_sha256"] != fingerprint
        return {
            "status": "STALE" if stale and record["status"] != "RUNNING" else record["status"],
            "summary": None if stale else record["summary"],
            "run_id": record["run_id"],
            "error": record["error"],
        }

    def generate(self, clip_id: str, *, request_id: str, provider_id: int) -> dict[str, Any]:
        clip = self.detail(clip_id)
        if not any(str(s.get("text", "")).strip() for s in clip["sentences"]):
            raise ValueError("This clip has no transcript to summarize")
        source, fingerprint = summary_source(clip)
        if len(source) > 100_000:
            raise ValueError("Clip transcript is too large; select a shorter clip")
        # Validate the selected, enabled provider before claiming; never silently use a default.
        self.runs.providers.configured(provider_id=provider_id, require_enabled=True)
        refund = self.charge() if self.charge else _no_refund
        if not self.store.claim(clip_id, request_id, fingerprint):
            refund()
            return self.state(clip_id)
        try:
            self._generate_claimed(clip_id, request_id, provider_id, clip, source)
        except Exception:
            refund()
            raise
        return self.state(clip_id)

    def enqueue(self, clip_id: str, *, request_id: str, provider_id: int, schedule) -> dict:
        """Persist RUNNING before responding; background work survives page navigation."""
        clip = self.detail(clip_id)
        source, fingerprint = summary_source(clip)
        if not any(str(s.get("text", "")).strip() for s in clip["sentences"]):
            raise ValueError("This clip has no transcript to summarize")
        if len(source) > 100_000:
            raise ValueError("Clip transcript is too large; select a shorter clip")
        self.runs.providers.configured(provider_id=provider_id, require_enabled=True)
        refund = self.charge() if self.charge else _no_refund
        if self.store.claim(clip_id, request_id, fingerprint):
            schedule(self._background, clip_id, request_id, provider_id, clip, source, refund)
        else:
            refund()
        return self.state(clip_id)

    def _background(self, clip_id, request_id, provider_id, clip, source, refund=None):
        try:
            self._generate_claimed(clip_id, request_id, provider_id, clip, source)
        except Exception:
            # The persisted FAILED status and AI run audit are the recovery surface.
            # A background failure must not retry a possibly billable request.
            (refund or _no_refund)()
            return

    def _generate_claimed(self, clip_id, request_id, provider_id, clip, source):
        prompt = CLIP_SUMMARY_V1.render(clip_json=source)
        try:
            result = self.runs.run(
                task="clip.summary",
                audit_task="clip_summary",
                episode_id=clip["episode_id"],
                provider_id=provider_id,
                prompt_version=prompt.version,
                system=prompt.system,
                user=prompt.user,
                json_output=True,
                output_validator=validate_clip_summary,
            )
            output = validate_clip_summary(result["output"])
            self.store.finish(clip_id, request_id, summary=output, run_id=result["run_id"])
        except Exception:
            # Detailed provider errors belong to AIRunService's audit, not public content.
            self.store.finish(clip_id, request_id, error="Clip summary failed; review the AI run")
            raise
        return self.state(clip_id)


def _no_refund() -> None:
    return None
