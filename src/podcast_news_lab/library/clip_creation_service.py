"""One deliberate cut optionally starts one audited summary, never a read side effect."""

from threading import Lock

from podcast_news_lab.accounts.credits_store import InsufficientCreditsError
from podcast_news_lab.library.clip_service import ClipBadRequest, ClipService
from podcast_news_lab.library.clip_summary_service import ClipSummaryService


class ClipCreationService:
    def __init__(self, clips: ClipService, summaries: ClipSummaryService) -> None:
        self.clips, self.summaries = clips, summaries
        # The local app has one API process. Serialize creation claims, not AI work.
        self._claim_lock = Lock()

    def create(self, *, auto_summary=None, schedule=None, **values) -> dict:
        if auto_summary is None:
            return self.clips.create(**values)
        if not auto_summary.confirmed:
            raise ClipBadRequest("Explicit automatic-summary confirmation is required")
        request_id = str(auto_summary.request_id)
        with self._claim_lock:
            existing = self.summaries.store.clip_for_request(request_id)
            if existing:
                clip = self.clips.detail(existing)
                if any(
                    clip[key] != values[key]
                    for key in ("episode_id", "start_seconds", "end_seconds")
                ):
                    raise ClipBadRequest("This request already belongs to a different clip range")
                return {**clip, "summary_status": self.summaries.state(existing)["status"]}
            # Reject missing/disabled providers before creating any media or records.
            self.summaries.runs.providers.configured(
                provider_id=auto_summary.provider_id, require_enabled=True
            )
            clip = self.clips.create(**values)
            try:
                state = self.summaries.enqueue(
                    clip["id"],
                    request_id=request_id,
                    provider_id=auto_summary.provider_id,
                    schedule=schedule,
                )
            except (ValueError, InsufficientCreditsError) as exc:
                # Audio creation succeeded. Do not disguise it as failure and cause
                # a duplicate cut on retry; report the summary-specific limitation.
                return {**clip, "summary_status": "NOT_STARTED", "summary_error": str(exc)}
            return {**clip, "summary_status": state["status"]}
