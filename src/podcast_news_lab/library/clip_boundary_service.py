"""Audited clip-boundary planning over canonical, bounded transcript sentences."""

import json
import math
from collections.abc import Callable
from typing import Any

from podcast_news_lab.ai.run_service import AIRunService
from podcast_news_lab.library.clip_service import ClipBadRequest
from podcast_news_lab.prompts.clip import CLIP_BOUNDARY_V2


class ClipBoundaryService:
    def __init__(self, transcript: Callable[[int], dict[str, Any]], runs: AIRunService):
        self.transcript, self.runs = transcript, runs

    def plan(self, episode_id: int, anchor_id: int, provider_id: int) -> dict:
        sentences = self.transcript(episode_id).get("sentences", [])
        index = next((i for i, s in enumerate(sentences) if s["id"] == anchor_id), None)
        if index is None:
            raise ClipBadRequest("Selected sentence is no longer available; reload the transcript")
        anchor = sentences[index]
        window = sentences[max(0, index - 40) : index + 60]
        if any(
            not math.isfinite(s["start_seconds"]) or not math.isfinite(s["end_seconds"])
            for s in window
        ):
            raise ValueError("Clip source timestamps are invalid")
        candidates = [
            {
                **{key: s[key] for key in ("id", "text", "start_seconds", "end_seconds")},
                "speaker": s.get("speaker"),
            }
            for s in window
            if s.get("kind") != "heading"
            and s["end_seconds"] >= anchor["start_seconds"] - 300
            and s["start_seconds"] <= anchor["end_seconds"] + 300
        ]
        ids = [s["id"] for s in candidates]
        if anchor_id not in ids or len(set(ids)) != len(ids):
            raise ClipBadRequest("Selected transcript has invalid sentence identifiers")
        source = json.dumps(
            {
                "anchor_id": anchor_id,
                "focus_start_id": sentences[max(0, index - 14)]["id"],
                "focus_end_id": sentences[min(len(sentences) - 1, index + 19)]["id"],
                "sentences": candidates,
                "has_before": bool(candidates and candidates[0]["id"] != sentences[0]["id"]),
                "has_after": bool(candidates and candidates[-1]["id"] != sentences[-1]["id"]),
            },
            ensure_ascii=False,
        )
        if len(source) > 50_000:
            raise ClipBadRequest("Selection context is too large; select an explicit range")

        def validate(output):
            if output.get("complete") is not True:
                raise ValueError(
                    "Context does not contain a complete exchange; select a manual range"
                )
            start, end = output.get("start_id"), output.get("end_id")
            if type(start) is not int or type(end) is not int or start not in ids or end not in ids:
                raise ValueError("Clip boundaries must be existing sentence IDs")
            first, last = ids.index(start), ids.index(end)
            if not first <= ids.index(anchor_id) <= last:
                raise ValueError("Clip boundaries must include the selected sentence")
            chosen = candidates[first : last + 1]
            previous = -1.0
            for sentence in chosen:
                a, b = sentence["start_seconds"], sentence["end_seconds"]
                if not (math.isfinite(a) and math.isfinite(b) and 0 <= a < b and a >= previous):
                    raise ValueError("Clip source timestamps are invalid")
                previous = a
            a, b = chosen[0]["start_seconds"], chosen[-1]["end_seconds"]
            if not 0 < b - a <= 600:
                raise ValueError("Clip boundaries exceed the ten-minute limit")
            return {"start_id": start, "end_id": end, "complete": True}

        prompt = CLIP_BOUNDARY_V2.render(context_json=source)
        configured = self.runs.providers.configured(provider_id=provider_id, require_enabled=True)
        cached = self.runs.store.find_succeeded_by_input(
            task="clip_boundary",
            episode_id=episode_id,
            provider=configured.profile,
            prompt_version=prompt.version,
            system=prompt.system,
            user=prompt.user,
        )
        if cached:
            output = validate(json.loads(cached[0]["output_json"]))
            run_id = cached[0]["id"]
        else:
            result = self.runs.run(
                task="clip.boundary",
                audit_task="clip_boundary",
                episode_id=episode_id,
                provider_id=provider_id,
                prompt_version=prompt.version,
                system=prompt.system,
                user=prompt.user,
                json_output=True,
                output_validator=validate,
            )
            output, run_id = validate(result["output"]), result["run_id"]
        return {
            "start_seconds": candidates[ids.index(output["start_id"])]["start_seconds"],
            "end_seconds": candidates[ids.index(output["end_id"])]["end_seconds"],
            "run_id": run_id,
        }
