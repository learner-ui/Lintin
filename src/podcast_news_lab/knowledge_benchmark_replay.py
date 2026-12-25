"""Exact-input reuse of a validated planner for controlled expansion experiments."""

import hashlib
import json
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import Any


def validate_implementation_snapshot(
    project: Path, candidate: dict[str, Any], *, knowledge_version: str
) -> None:
    """Verify the code whose identity is frozen alongside replay inputs."""

    hashes = candidate.get("implementation_hashes", {})
    if knowledge_version == "episode-knowledge-v57-independent-story-selection" and (
        "src/podcast_news_lab/prompts/knowledge_selection.py" not in hashes
    ):
        raise ValueError("Editorial selection candidate must freeze its prompt implementation")
    for relative, fingerprint in hashes.items():
        path = (project / relative).resolve()
        if not path.is_relative_to((project / "src").resolve()):
            raise ValueError("Frozen implementation must be inside project source")
        if hashlib.sha256(path.read_bytes()).hexdigest() != fingerprint:
            raise ValueError(f"Frozen implementation changed: {relative}")


class FrozenPlanReplay:
    def __init__(self, delegate: Callable[..., dict[str, Any]], stage: dict[str, Any]) -> None:
        if (
            stage.get("task") != "benchmark.knowledge.plan"
            or stage.get("status") != "SUCCEEDED"
            or stage.get("valid") is not True
            or not isinstance(stage.get("output", {}).get("outline"), list)
            or not stage.get("run_id")
            or not stage.get("input_sha256")
        ):
            raise ValueError("Replay requires a validated, identified planning stage")
        self.delegate = delegate
        self.stage = deepcopy(stage)

    def __call__(self, **kwargs: Any) -> dict[str, Any]:
        if kwargs["task"] != "knowledge.plan":
            return self.delegate(**kwargs)
        fingerprint = hashlib.sha256(f"{kwargs['system']}\n\n{kwargs['user']}".encode()).hexdigest()
        if (
            fingerprint != self.stage["input_sha256"]
            or kwargs["episode_id"] != self.stage["episode_id"]
            or kwargs["prompt_version"] != self.stage["prompt_version"]
        ):
            raise ValueError("Frozen planner input or identity changed; no request sent")
        return {
            "run_id": self.stage["run_id"],
            "output": deepcopy(self.stage["output"]),
            "reused": True,
        }


def load_frozen_planner(root: Path, case: dict[str, Any], model: str) -> dict[str, Any]:
    path = (root / case["frozen_plan_report"]).resolve()
    if not path.is_relative_to(root.resolve()) or not path.is_file():
        raise ValueError("Frozen plan must be a managed local benchmark report")
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != case["frozen_plan_report_sha256"]:
        raise ValueError("Frozen planning report changed")
    stages = json.loads(data)
    planners = [s for s in stages if s.get("task") == "benchmark.knowledge.plan"]
    if len(planners) != 1:
        raise ValueError("Frozen report must identify exactly one planning stage")
    stage = planners[0]
    if stage.get("episode_id") != case["episode_id"] or stage.get("model") != model:
        raise ValueError("Frozen planner episode or model changed")
    return stage
