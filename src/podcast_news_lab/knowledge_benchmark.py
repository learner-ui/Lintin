"""Explicitly authorized, non-publishing knowledge runs through production services."""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import time
from contextlib import contextmanager
from pathlib import Path
from threading import Lock
from typing import Any

from podcast_news_lab.ai.compatibility import AICompatibilityBoundary
from podcast_news_lab.ai.provider_service import AIProviderService
from podcast_news_lab.ai.provider_store import AIProviderStore
from podcast_news_lab.ai.run_service import AIRunService
from podcast_news_lab.ai.run_store import AIRunStore
from podcast_news_lab.ai_provider import MacKeychainSecretStore
from podcast_news_lab.db import Database
from podcast_news_lab.episodes.knowledge_planning import PlannedKnowledgeGeneration
from podcast_news_lab.episodes.knowledge_service import EpisodeKnowledgeService
from podcast_news_lab.episodes.persistence import EpisodePersistence
from podcast_news_lab.knowledge_benchmark_replay import (
    FrozenPlanReplay,
    load_frozen_planner,
    validate_implementation_snapshot,
)
from podcast_news_lab.presentation import plain_text
from podcast_news_lab.prompt_registry import episode_knowledge_language_instructions, get_prompt
from podcast_news_lab.transcript_cleanup_rules import detect_transcript_language

DEFAULT_SINGLE_REQUEST_MAX_CHARS = 160_000
MAX_BENCHMARK_FULL_INPUT_CHARS = 800_000


def benchmark_single_request_max_chars(candidate: dict[str, Any]) -> int:
    """Validate the explicit benchmark-only full-input override."""

    value = candidate.get("single_request_max_chars", DEFAULT_SINGLE_REQUEST_MAX_CHARS)
    if (
        type(value) is not int
        or value < 160_000
        or value > MAX_BENCHMARK_FULL_INPUT_CHARS
    ):
        raise ValueError("Benchmark full-input override must be between 160000 and 800000")
    return value


def validate_token_evidence_protocol(
    token_modes: list[bool],
    *,
    source_evidence_v15: bool,
    complete_source_text: bool,
    reuse_frozen_plan: bool,
) -> None:
    """Keep legacy evidence replays frozen while allowing v45 to test planning."""

    if any(token_modes) and not (source_evidence_v15 and complete_source_text):
        raise ValueError(
            "Token evidence requires --source-evidence-v15 and --complete-source-text"
        )
    # v45 and v49 are the candidates whose planner is part of the experiment.
    # Earlier candidates remain expansion-only ablations over a frozen plan.
    if any(token_modes[:4]) and not reuse_frozen_plan:
        raise ValueError(
            "Token evidence v1-v4 requires --reuse-frozen-plan; v5 may run a fresh planner"
        )


def validate_frozen_plan(
    project: Path,
    candidate: dict[str, Any],
    *,
    plan_version: str = "episode-chapter-plan-v1",
    knowledge_version: str = "episode-knowledge-v19-locked-plan",
) -> None:
    expected = {
        "src/podcast_news_lab/prompts/knowledge_plan.py": "prompt_file_sha256",
        "src/podcast_news_lab/prompts/knowledge_editorial.py": "base_prompt_file_sha256",
        "src/podcast_news_lab/episodes/knowledge_planning.py": "planner_file_sha256",
    }
    optional = {
        "src/podcast_news_lab/episodes/knowledge_chapters.py": "chapters_file_sha256",
        "src/podcast_news_lab/episodes/knowledge_service.py": "knowledge_service_file_sha256",
        "src/podcast_news_lab/knowledge_benchmark.py": "benchmark_file_sha256",
        "src/podcast_news_lab/prompts/registry.py": "registry_file_sha256",
        "src/podcast_news_lab/episodes/knowledge_source_windows.py": "source_windows_file_sha256",
        "src/podcast_news_lab/prompts/knowledge_output_design.py": "output_design_file_sha256",
        "src/podcast_news_lab/knowledge_benchmark_replay.py": "replay_file_sha256",
        "src/podcast_news_lab/episodes/knowledge_quote_evidence.py": "quote_evidence_file_sha256",
        "src/podcast_news_lab/episodes/knowledge_evidence_excerpt.py": (
            "evidence_excerpt_file_sha256"
        ),
        "src/podcast_news_lab/episodes/knowledge_outline_validation.py": (
            "outline_validation_file_sha256"
        ),
        "src/podcast_news_lab/prompts/knowledge_expansion_legacy.py": (
            "expansion_legacy_file_sha256"
        ),
        "src/podcast_news_lab/episodes/knowledge_plan_quality.py": "plan_quality_file_sha256",
        "src/podcast_news_lab/episodes/knowledge_experiment_versions.py": (
            "experiment_versions_file_sha256"
        ),
    }
    if knowledge_version == "episode-knowledge-v52-complete-support-excerpts" and any(
        not candidate.get(key) for key in (
            "evidence_excerpt_file_sha256", "outline_validation_file_sha256",
            "expansion_legacy_file_sha256",
        )
    ):
        raise ValueError("Excerpt candidate must freeze its evidence projection and dependencies")
    for relative, key in expected.items():
        if hashlib.sha256((project / relative).read_bytes()).hexdigest() != candidate.get(key):
            raise ValueError("Frozen candidate changed; refuse generation on this evaluation set")
    for relative, key in optional.items():
        expected_hash = candidate.get(key)
        if (
            expected_hash is not None
            and hashlib.sha256((project / relative).read_bytes()).hexdigest() != expected_hash
        ):
            raise ValueError("Frozen candidate changed; refuse generation on this evaluation set")
    if (
        candidate.get("plan_version") != plan_version
        or candidate.get("knowledge_version") != knowledge_version
    ):
        raise ValueError("Frozen candidate does not match the experimental planning pipeline")
    validate_implementation_snapshot(project, candidate, knowledge_version=knowledge_version)


class GenerationBudget:
    """Reserve every provider attempt durably, including interrupted attempts."""

    def __init__(self, directory: Path, case_ids: list[str], limit: int) -> None:
        if type(limit) is not int or limit <= 0:
            raise ValueError("Generation budget must be a positive integer")
        if not case_ids or not all(case.isascii() and case.isalnum() for case in case_ids):
            raise ValueError("Case IDs must be simple ASCII identifiers")
        self.directory, self.case_ids, self.limit = directory, case_ids, limit

    @contextmanager
    def reserve(self):
        with (self.directory / ".generation-budget.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            count = 0
            for path in self.directory.glob("*.json"):
                if any(path.name.startswith(f"{case}-") for case in self.case_ids):
                    if path.is_symlink():
                        raise ValueError("Benchmark reports cannot be symlinks")
                    attempts = json.loads(path.read_text(encoding="utf-8"))
                    if not isinstance(attempts, list):
                        raise ValueError("Invalid benchmark report; refuse uncertain budget")
                    count += len(attempts)
            if count >= self.limit:
                raise ValueError("Generation call budget exhausted; no request sent")
            # The caller flushes its RUNNING entry before releasing the file lock.
            yield


class BenchmarkRuns:
    """Keep provider behavior, but isolate audit tasks from published knowledge."""

    def __init__(
        self, runs: AIRunService, destination: Path, budget: GenerationBudget | None = None,
        *, expected_prompt_versions: dict[str, str] | None = None,
    ) -> None:
        self.runs = runs
        self.destination = destination
        self.attempts: list[dict[str, Any]] = []
        self.budget = budget
        self.expected_prompt_versions = expected_prompt_versions
        self.lock = Lock()

    def _flush(self) -> None:
        pending = self.destination.with_suffix(".pending")
        pending.write_text(
            json.dumps(self.attempts, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        os.replace(pending, self.destination)

    def __call__(self, **kwargs: Any) -> dict[str, Any]:
        if self.expected_prompt_versions is not None and (
            self.expected_prompt_versions.get(kwargs["task"]) != kwargs["prompt_version"]
        ):
            raise ValueError("Actual prompt version differs from frozen candidate; no request sent")
        kwargs["audit_task"] = "benchmark." + kwargs.get("audit_task", kwargs["task"])
        attempt = {
            "task": kwargs["audit_task"],
            "episode_id": kwargs["episode_id"],
            "prompt_version": kwargs["prompt_version"],
            "input_sha256": hashlib.sha256(
                f"{kwargs['system']}\n\n{kwargs['user']}".encode()
            ).hexdigest(),
            "status": "RUNNING",
        }
        if kwargs.get("citations") and kwargs["citations"][0].get("chapter_plan_run_id"):
            attempt["chapter_plan_run_id"] = kwargs["citations"][0]["chapter_plan_run_id"]
        with self.lock:
            if self.budget:
                with self.budget.reserve():
                    self.attempts.append(attempt)
                    self._flush()
            else:
                self.attempts.append(attempt)
                self._flush()
        validator = kwargs.get("output_validator")

        def validate(output: dict[str, Any]) -> dict[str, Any]:
            with self.lock:
                attempt["output"] = output
            try:
                result = validator(output) if validator else output
            except ValueError as exc:
                with self.lock:
                    attempt["validation_error"] = str(exc)
                raise
            with self.lock:
                attempt["output"] = result
                attempt["valid"] = True
            return result

        kwargs["output_validator"] = validate
        started = time.monotonic()
        try:
            result = self.runs.run(**kwargs)
            with self.lock:
                attempt.update({k: result[k] for k in ("run_id", "latency_ms", "usage", "model")})
                attempt["status"] = "SUCCEEDED"
            return result
        except Exception as exc:
            with self.lock:
                attempt.update(
                    status="FAILED",
                    error_type=type(exc).__name__,
                    elapsed_ms=round((time.monotonic() - started) * 1000),
                    usage=None,
                )
            raise
        finally:
            # No prompts, transcripts, provider settings or secrets in the report.
            with self.lock:
                self._flush()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--case", required=True)
    parser.add_argument("--label", required=True)
    versions = parser.add_mutually_exclusive_group()
    versions.add_argument("--version")
    versions.add_argument("--chapter-planning", action="store_true")
    versions.add_argument(
        "--outline-first",
        action="store_true",
        help="Use the experimental visible-outline-first candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence",
        action="store_true",
        help="Use the experimental source-evidence outline candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v2",
        action="store_true",
        help="Use the experimental coverage-first source-evidence candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v3",
        action="store_true",
        help=(
            "Use the experimental coverage/schema source-evidence candidate from a fresh manifest."
        ),
    )
    versions.add_argument(
        "--source-evidence-v4",
        action="store_true",
        help="Use the experimental topic-split source-evidence candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v5",
        action="store_true",
        help="Use the experimental atomic-unit source-evidence candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v6",
        action="store_true",
        help="Use the experimental complete-source-catalog candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v7",
        action="store_true",
        help="Use the experimental deterministic-assembly candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v8",
        action="store_true",
        help="Use the experimental compact-source-range candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v9",
        action="store_true",
        help="Use the experimental ordered-source-boundary candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v10",
        action="store_true",
        help="Use the experimental indexed-source-boundary candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v11",
        action="store_true",
        help="Use the experimental window-only expansion candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v12",
        action="store_true",
        help="Use the experimental editorial-coverage window candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v13",
        action="store_true",
        help="Use the experimental global-index topic-window candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v14",
        action="store_true",
        help="Use the experimental explicit-topic-allowlist candidate from a fresh manifest.",
    )
    versions.add_argument(
        "--source-evidence-v15",
        action="store_true",
        help="Use the experimental namespaced-topic-token candidate from a fresh manifest.",
    )
    parser.add_argument("--complete-source-text", action="store_true")
    parser.add_argument("--output-design", action="store_true")
    parser.add_argument("--token-evidence", action="store_true")
    parser.add_argument("--token-evidence-v2", action="store_true")
    parser.add_argument("--token-evidence-v3", action="store_true")
    parser.add_argument("--token-evidence-v4", action="store_true")
    parser.add_argument("--token-evidence-v5", action="store_true")
    parser.add_argument("--token-evidence-v6", action="store_true")
    parser.add_argument("--token-evidence-v7", action="store_true")
    parser.add_argument("--source-bounded-evidence", action="store_true")
    parser.add_argument("--evidence-excerpts", action="store_true")
    parser.add_argument(
        "--editorial-fact-density-v1", action="store_true",
        help="Use the opt-in v53 one-fact-per-topic density renderer.",
    )
    parser.add_argument(
        "--editorial-fact-density-v2", action="store_true",
        help="Use the opt-in v54 balanced one-or-two-fact renderer.",
    )
    parser.add_argument(
        "--editorial-field-coverage-v1", action="store_true",
        help="Use the opt-in v55 cross-chapter field coverage renderer.",
    )
    parser.add_argument("--ledger-aware-render-v1", action="store_true")
    parser.add_argument("--independent-story-selection", action="store_true")
    parser.add_argument("--claim-grounding-v1", action="store_true")
    parser.add_argument("--topic-ledger", action="store_true")
    parser.add_argument("--planner-coverage-review", action="store_true")
    parser.add_argument("--evidence-budget-v1", action="store_true")
    parser.add_argument("--evidence-budget-v2", action="store_true")
    parser.add_argument(
        "--editorial-plan-v15",
        action="store_true",
        help="Pair token-evidence-v5 with the fresh v15 chapter decision ledger.",
    )
    parser.add_argument(
        "--editorial-plan-v16",
        action="store_true",
        help="Pair token-evidence-v5 with the fresh v16 chapter decision ledger.",
    )
    parser.add_argument(
        "--editorial-plan-v17",
        action="store_true",
        help="Pair token-evidence-v6 with the fresh v17 support-range ledger.",
    )
    parser.add_argument(
        "--editorial-plan-v18",
        action="store_true",
        help="Pair token-evidence-v6 with the fresh v18 narrative-arc ledger.",
    )
    parser.add_argument(
        "--editorial-plan-v19",
        action="store_true",
        help="Pair token-evidence-v6 with the fresh v19 narrative-coverage ledger.",
    )
    parser.add_argument(
        "--editorial-plan-v20",
        action="store_true",
        help="Pair token-evidence-v6 with the fresh v20 ordered editorial audit.",
    )
    parser.add_argument(
        "--editorial-plan-v23", action="store_true",
        help="Pair token-evidence-v7 with the substantive topic coverage planner v23.",
    )
    parser.add_argument(
        "--editorial-plan-v24", action="store_true",
        help="Pair token-evidence-v7 with the long-form topic coverage planner v24.",
    )
    parser.add_argument(
        "--editorial-plan-v25", action="store_true",
        help="Pair token-evidence-v7 with the language-aware interview planner v25.",
    )
    parser.add_argument(
        "--editorial-plan-v26", action="store_true",
        help="Pair token-evidence-v7 with the narrative stage boundary planner v26.",
    )
    parser.add_argument("--reuse-frozen-plan", action="store_true")
    parser.add_argument("--allow-paid-text-generation", action="store_true")
    args = parser.parse_args()
    if not args.allow_paid_text_generation:
        parser.error("Explicit --allow-paid-text-generation is required")
    if args.source_bounded_evidence and not (
        args.token_evidence_v7 and (
            args.editorial_plan_v20 or args.editorial_plan_v23 or args.editorial_plan_v24
            or args.editorial_plan_v25
            or args.editorial_plan_v26
        )
    ):
        parser.error(
            "Source-bounded evidence requires --token-evidence-v7 and an editorial planner"
        )
    if args.evidence_excerpts and not args.source_bounded_evidence:
        parser.error("Evidence excerpts require --source-bounded-evidence")
    if (
        args.editorial_fact_density_v1 or args.editorial_fact_density_v2
        or args.editorial_field_coverage_v1
        or args.ledger_aware_render_v1
        or args.independent_story_selection
    ) and not args.evidence_excerpts:
        parser.error("Fact-density renderer requires --evidence-excerpts")
    if args.topic_ledger and not args.source_bounded_evidence:
        parser.error("Topic ledger requires --source-bounded-evidence")
    if args.planner_coverage_review and not args.source_bounded_evidence:
        parser.error("Planner coverage review requires --source-bounded-evidence")
    if args.ledger_aware_render_v1 and not args.topic_ledger:
        parser.error("Ledger-aware renderer requires --topic-ledger")
    if (args.complete_source_text or args.reuse_frozen_plan) and not args.source_evidence_v15:
        parser.error("Complete text and frozen planning require --source-evidence-v15")
    if args.output_design and not args.complete_source_text:
        parser.error("Output design requires --complete-source-text")
    token_modes = [
        args.token_evidence,
        args.token_evidence_v2,
        args.token_evidence_v3,
        args.token_evidence_v4,
        args.token_evidence_v5,
        args.token_evidence_v6,
        args.token_evidence_v7,
    ]
    if any(token_modes) and args.output_design:
        parser.error("Token evidence cannot be combined with --output-design")
    if sum(token_modes) > 1:
        parser.error("Token evidence v1, v2, v3, v4, v5, and v6 are mutually exclusive")
    if args.editorial_plan_v15 and not args.token_evidence_v5:
        parser.error("Editorial planner v15 requires --token-evidence-v5")
    if args.editorial_plan_v15 and args.reuse_frozen_plan:
        parser.error("Editorial planner v15 requires a fresh planner")
    if args.editorial_plan_v16 and not args.token_evidence_v5:
        parser.error("Editorial planner v16 requires --token-evidence-v5")
    if args.editorial_plan_v17 and not args.token_evidence_v6:
        parser.error("Editorial planner v17 requires --token-evidence-v6")
    if args.editorial_plan_v18 and not args.token_evidence_v6:
        parser.error("Editorial planner v18 requires --token-evidence-v6")
    if args.editorial_plan_v19 and not args.token_evidence_v6:
        parser.error("Editorial planner v19 requires --token-evidence-v6")
    if args.editorial_plan_v20 and not (args.token_evidence_v6 or args.token_evidence_v7):
        parser.error("Editorial planner v20 requires --token-evidence-v6")
    if args.editorial_plan_v23 and not args.token_evidence_v7:
        parser.error("Editorial planner v23 requires --token-evidence-v7")
    if args.editorial_plan_v24 and not args.token_evidence_v7:
        parser.error("Editorial planner v24 requires --token-evidence-v7")
    if args.editorial_plan_v25 and not args.token_evidence_v7:
        parser.error("Editorial planner v25 requires --token-evidence-v7")
    if args.editorial_plan_v26 and not args.token_evidence_v7:
        parser.error("Editorial planner v26 requires --token-evidence-v7")
    if args.evidence_budget_v1 and not (args.token_evidence_v5 and args.editorial_plan_v16):
        parser.error("Visible evidence budget requires --token-evidence-v5 --editorial-plan-v16")
    if args.evidence_budget_v2 and not (
        args.token_evidence_v6
        and (
            args.editorial_plan_v17
            or args.editorial_plan_v18
            or args.editorial_plan_v19
            or args.editorial_plan_v20
        )
    ):
        parser.error(
            "Visible evidence budget v2 requires --token-evidence-v6 "
            "--editorial-plan-v17, --editorial-plan-v18, --editorial-plan-v19, "
            "or --editorial-plan-v20"
        )
    if args.editorial_plan_v16 and args.reuse_frozen_plan and not args.evidence_budget_v1:
        parser.error("Editorial planner v16 requires a fresh planner")
    if args.editorial_plan_v17 and args.reuse_frozen_plan and not args.evidence_budget_v2:
        parser.error("Editorial planner v17 requires a fresh planner")
    if args.editorial_plan_v18 and args.reuse_frozen_plan and not args.evidence_budget_v2:
        parser.error("Editorial planner v18 requires a fresh planner")
    if args.editorial_plan_v19 and args.reuse_frozen_plan and not args.evidence_budget_v2:
        parser.error("Editorial planner v19 requires a fresh planner")
    if (args.editorial_plan_v20 and args.reuse_frozen_plan
        and not (args.evidence_budget_v2 or args.source_bounded_evidence)):
        parser.error("Editorial planner v20 requires a fresh planner")
    if sum(
        bool(value)
        for value in (
            args.editorial_plan_v15,
            args.editorial_plan_v16,
            args.editorial_plan_v17,
            args.editorial_plan_v18,
            args.editorial_plan_v19,
            args.editorial_plan_v20,
            args.editorial_plan_v23,
            args.editorial_plan_v24,
            args.editorial_plan_v25,
            args.editorial_plan_v26,
        )
    ) > 1:
        parser.error("Editorial planner candidates are mutually exclusive")
    try:
        validate_token_evidence_protocol(
            token_modes,
            source_evidence_v15=args.source_evidence_v15,
            complete_source_text=args.complete_source_text,
            reuse_frozen_plan=args.reuse_frozen_plan,
        )
    except ValueError as exc:
        parser.error(str(exc))
    root = Path(__file__).resolve().parents[2] / "benchmarks/prompts/local"
    manifest_path = args.manifest.resolve()
    if not manifest_path.is_relative_to(root):
        parser.error("Real sample manifests must be in benchmarks/prompts/local")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    budget = GenerationBudget(
        manifest_path.parent,
        [item["case_id"] for item in manifest["cases"]],
        manifest["max_generation_calls"],
    )
    case = next(item for item in manifest["cases"] if item["case_id"] == args.case)
    project = Path(__file__).resolve().parents[2]
    if case["split"] == "held_out" and not (
        args.chapter_planning
        or args.outline_first
        or args.source_evidence
        or args.source_evidence_v2
        or args.source_evidence_v3
        or args.source_evidence_v4
        or args.source_evidence_v5
        or args.source_evidence_v6
            or args.source_evidence_v7
            or args.source_evidence_v8
            or args.source_evidence_v9
            or args.source_evidence_v10
            or args.source_evidence_v11
            or args.source_evidence_v12
            or args.source_evidence_v13
            or args.source_evidence_v14
            or args.source_evidence_v15
            or args.token_evidence_v2
            or args.token_evidence_v3
            or args.token_evidence_v4
            or args.token_evidence_v5
            or args.token_evidence_v6
            or args.editorial_plan_v15
            or args.editorial_plan_v16
            or args.editorial_plan_v17
            or args.editorial_plan_v18
            or args.editorial_plan_v19
        ):
        parser.error("Held-out runs require an explicitly frozen planning candidate")
    if args.chapter_planning:
        validate_frozen_plan(project, manifest.get("frozen_candidate", {}))
    if args.outline_first:
        validate_frozen_plan(
            project,
            manifest.get("outline_first_candidate", {}),
            plan_version="episode-chapter-outline-v2",
            knowledge_version="episode-knowledge-v20-outline-first",
        )
    if args.source_evidence:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_candidate", {}),
            plan_version="episode-chapter-outline-v3-source-evidence",
            knowledge_version="episode-knowledge-v21-source-evidence",
        )
    if args.source_evidence_v2:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v2_candidate", {}),
            plan_version="episode-chapter-outline-v4-source-evidence-coverage",
            knowledge_version="episode-knowledge-v22-source-evidence-coverage",
        )
    if args.source_evidence_v3:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v3_candidate", {}),
            plan_version="episode-chapter-outline-v5-source-evidence-coverage",
            knowledge_version="episode-knowledge-v23-source-evidence-coverage-schema",
        )
    if args.source_evidence_v4:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v4_candidate", {}),
            plan_version="episode-chapter-outline-v6-source-evidence-coverage",
            knowledge_version="episode-knowledge-v24-source-evidence-coverage-schema",
        )
    if args.source_evidence_v5:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v5_candidate", {}),
            plan_version="episode-chapter-outline-v7-source-evidence-atomic-units",
            knowledge_version="episode-knowledge-v25-source-evidence-atomic-units",
        )
    if args.source_evidence_v6:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v6_candidate", {}),
            plan_version="episode-chapter-outline-v8-source-catalog",
            knowledge_version="episode-knowledge-v26-source-catalog",
        )
    if args.source_evidence_v7:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v7_candidate", {}),
            plan_version="episode-chapter-outline-v9-deterministic-assembly",
            knowledge_version="episode-knowledge-v27-deterministic-assembly",
        )
    if args.source_evidence_v8:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v8_candidate", {}),
            plan_version="episode-chapter-outline-v10-compact-source-ranges",
            knowledge_version="episode-knowledge-v28-compact-source-ranges",
        )
    if args.source_evidence_v9:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v9_candidate", {}),
            plan_version="episode-chapter-outline-v11-ordered-source-boundaries",
            knowledge_version="episode-knowledge-v29-ordered-source-boundaries",
        )
    if args.source_evidence_v10:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v10_candidate", {}),
            plan_version="episode-chapter-outline-v12-source-index-boundaries",
            knowledge_version="episode-knowledge-v30-indexed-topic-windows",
        )
    if args.source_evidence_v11:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v11_candidate", {}),
            plan_version="episode-chapter-outline-v12-source-index-boundaries",
            knowledge_version="episode-knowledge-v31-window-only-expansion",
        )
    if args.source_evidence_v12:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v12_candidate", {}),
            plan_version="episode-chapter-outline-v13-editorial-coverage",
            knowledge_version="episode-knowledge-v35-editorial-window-expansion",
        )
    if args.source_evidence_v13:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v13_candidate", {}),
            plan_version="episode-chapter-outline-v13-editorial-coverage",
            knowledge_version="episode-knowledge-v36-global-topic-windows",
        )
    if args.source_evidence_v14:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v14_candidate", {}),
            plan_version="episode-chapter-outline-v13-editorial-coverage",
            knowledge_version="episode-knowledge-v37-explicit-topic-allowlists",
        )
    if args.evidence_excerpts:
        validate_frozen_plan(
            project,
            manifest.get("evidence_excerpts_candidate", {}),
            plan_version=("episode-chapter-outline-v26-narrative-stage-boundaries"
                          if args.editorial_plan_v26
                          else "episode-chapter-outline-v25-language-aware-interview-coverage"
                          if args.editorial_plan_v25
                          else "episode-chapter-outline-v24-long-form-topic-coverage"
                          if args.editorial_plan_v24
                          else "episode-chapter-outline-v23-substantive-topic-coverage"
                          if args.editorial_plan_v23
                          else "episode-chapter-outline-v22-adaptive-density-audit"),
            knowledge_version=("episode-knowledge-v57-independent-story-selection"
                               if args.independent_story_selection
                               else "episode-knowledge-v56-ledger-aware-rendering"
                               if args.ledger_aware_render_v1
                               else "episode-knowledge-v55-field-coverage-review"
                               if args.editorial_field_coverage_v1
                               else "episode-knowledge-v54-balanced-fact-density"
                               if args.editorial_fact_density_v2
                               else "episode-knowledge-v53-fact-density-compression"
                               if args.editorial_fact_density_v1
                               else "episode-knowledge-v52-complete-support-excerpts"),
        )
    elif args.source_bounded_evidence:
        validate_frozen_plan(
            project,
            manifest.get("source_bounded_evidence_candidate", {}),
            plan_version="episode-chapter-outline-v20-ordered-editorial-audit",
            knowledge_version="episode-knowledge-v51-source-bounded-evidence",
        )
    elif args.editorial_plan_v20:
        validate_frozen_plan(
            project,
            manifest.get("editorial_plan_v20_candidate", {}),
            plan_version="episode-chapter-outline-v20-ordered-editorial-audit",
            knowledge_version=(
                "episode-knowledge-v50-preflight-evidence-budget"
                if args.token_evidence_v7
                else "episode-knowledge-v49-editorial-support-evidence"
            ),
        )
    elif args.editorial_plan_v19:
        validate_frozen_plan(
            project,
            manifest.get("editorial_plan_v19_candidate", {}),
            plan_version="episode-chapter-outline-v19-narrative-coverage-audit",
            knowledge_version="episode-knowledge-v49-editorial-support-evidence",
        )
    elif args.editorial_plan_v18:
        validate_frozen_plan(
            project,
            manifest.get("editorial_plan_v18_candidate", {}),
            plan_version="episode-chapter-outline-v18-narrative-arc-grouping",
            knowledge_version="episode-knowledge-v49-editorial-support-evidence",
        )
    elif args.evidence_budget_v2:
        validate_frozen_plan(
            project,
            manifest.get("evidence_budget_v2_candidate", {}),
            plan_version="episode-chapter-outline-v17-editorial-support-ranges",
            knowledge_version="episode-knowledge-v49-editorial-support-evidence",
        )
    elif args.editorial_plan_v17:
        validate_frozen_plan(
            project,
            manifest.get("editorial_plan_v17_candidate", {}),
            plan_version="episode-chapter-outline-v17-editorial-support-ranges",
            knowledge_version="episode-knowledge-v49-editorial-support-evidence",
        )
    elif args.evidence_budget_v1:
        validate_frozen_plan(
            project,
            manifest.get("evidence_budget_v1_candidate", {}),
            plan_version="episode-chapter-outline-v16-editorial-ledger",
            knowledge_version="episode-knowledge-v48-visible-evidence-budget",
        )
    elif args.editorial_plan_v16:
        validate_frozen_plan(
            project,
            manifest.get("editorial_plan_v16_candidate", {}),
            plan_version="episode-chapter-outline-v16-editorial-ledger",
            knowledge_version="episode-knowledge-v45-editorial-density",
        )
    elif args.editorial_plan_v15:
        validate_frozen_plan(
            project,
            manifest.get("editorial_plan_v15_candidate", {}),
            plan_version="episode-chapter-outline-v15-editorial-decision-ledger",
            knowledge_version="episode-knowledge-v45-editorial-density",
        )
    elif args.token_evidence_v7:
        validate_frozen_plan(
            project,
            manifest.get("token_evidence_v7_candidate", {}),
            plan_version="episode-chapter-outline-v17-editorial-support-ranges",
            knowledge_version="episode-knowledge-v50-preflight-evidence-budget",
        )
    elif args.token_evidence_v6:
        validate_frozen_plan(
            project,
            manifest.get("token_evidence_v6_candidate", {}),
            plan_version="episode-chapter-outline-v17-editorial-support-ranges",
            knowledge_version="episode-knowledge-v49-editorial-support-evidence",
        )
    elif args.token_evidence_v5:
        validate_frozen_plan(
            project,
            manifest.get("token_evidence_v5_candidate", {}),
            plan_version="episode-chapter-outline-v14-editorial-boundaries",
            knowledge_version="episode-knowledge-v45-editorial-density",
        )
    elif args.token_evidence_v4:
        validate_frozen_plan(
            project,
            manifest.get("token_evidence_v4_candidate", {}),
            plan_version="episode-chapter-outline-v13-editorial-coverage",
            knowledge_version="episode-knowledge-v44-deterministic-evidence",
        )
    elif args.token_evidence_v3:
        validate_frozen_plan(
            project,
            manifest.get("token_evidence_v3_candidate", {}),
            plan_version="episode-chapter-outline-v13-editorial-coverage",
            knowledge_version="episode-knowledge-v43-compact-evidence-units",
        )
    elif args.source_evidence_v15:
        validate_frozen_plan(
            project,
            manifest.get("source_evidence_v15_candidate", {}),
            plan_version="episode-chapter-outline-v13-editorial-coverage",
            knowledge_version="episode-knowledge-v42-bounded-token-evidence"
            if args.token_evidence_v2
            else "episode-knowledge-v41-token-evidence"
            if args.token_evidence
            else "episode-knowledge-v40-evidence-output-design"
            if args.output_design else "episode-knowledge-v39-complete-source-text"
            if args.complete_source_text
            else "episode-knowledge-v38-namespaced-topic-source-tokens",
        )
    single_request_max_chars = DEFAULT_SINGLE_REQUEST_MAX_CHARS
    candidate_key = None
    if (
        args.outline_first
        or args.source_evidence
        or args.source_evidence_v2
        or args.source_evidence_v3
        or args.source_evidence_v4
        or args.source_evidence_v5
        or args.source_evidence_v6
        or args.source_evidence_v7
        or args.source_evidence_v8
        or args.source_evidence_v9
        or args.source_evidence_v10
        or args.source_evidence_v11
        or args.source_evidence_v12
        or args.source_evidence_v13
        or args.source_evidence_v14
        or args.source_evidence_v15
        or args.token_evidence_v2
        or args.token_evidence_v3
        or args.token_evidence_v4
        or args.token_evidence_v5
        or args.token_evidence_v6
        or args.editorial_plan_v15
        or args.editorial_plan_v16
        or args.editorial_plan_v17
        or args.editorial_plan_v18
        or args.editorial_plan_v19
        or args.editorial_plan_v20
        or args.evidence_budget_v1
        or args.evidence_budget_v2
    ):
        candidate_key = (
            "evidence_excerpts_candidate"
            if args.evidence_excerpts else "source_bounded_evidence_candidate"
            if args.source_bounded_evidence
            else "token_evidence_v7_candidate"
            if args.token_evidence_v7 and not args.editorial_plan_v20
            else "editorial_plan_v20_candidate"
            if args.editorial_plan_v20
            else "editorial_plan_v19_candidate"
            if args.editorial_plan_v19
            else "editorial_plan_v18_candidate"
            if args.editorial_plan_v18
            else "evidence_budget_v2_candidate"
            if args.evidence_budget_v2
            else "editorial_plan_v17_candidate"
            if args.editorial_plan_v17
            else "evidence_budget_v1_candidate"
            if args.evidence_budget_v1
            else "editorial_plan_v16_candidate"
            if args.editorial_plan_v16
            else "editorial_plan_v15_candidate"
            if args.editorial_plan_v15
            else "token_evidence_v5_candidate"
            if args.token_evidence_v5
            else "token_evidence_v6_candidate"
            if args.token_evidence_v6
            else "token_evidence_v4_candidate"
            if args.token_evidence_v4
            else "token_evidence_v3_candidate"
            if args.token_evidence_v3
            else
            "source_evidence_v15_candidate"
            if args.source_evidence_v15
            else
            "source_evidence_v14_candidate"
            if args.source_evidence_v14
            else
            "source_evidence_v13_candidate"
            if args.source_evidence_v13
            else "source_evidence_v12_candidate"
            if args.source_evidence_v12
            else
            "source_evidence_v10_candidate"
            if args.source_evidence_v10
            else "source_evidence_v11_candidate"
            if args.source_evidence_v11
            else "source_evidence_v9_candidate"
            if args.source_evidence_v9
            else "source_evidence_v8_candidate"
            if args.source_evidence_v8
            else "source_evidence_v7_candidate"
            if args.source_evidence_v7
            else "source_evidence_v6_candidate"
            if args.source_evidence_v6
            else "source_evidence_v5_candidate"
            if args.source_evidence_v5
            else "source_evidence_v4_candidate"
            if args.source_evidence_v4
            else "source_evidence_v3_candidate"
            if args.source_evidence_v3
            else "source_evidence_v2_candidate"
            if args.source_evidence_v2
            else "source_evidence_candidate"
            if args.source_evidence
            else "outline_first_candidate"
        )
        single_request_max_chars = benchmark_single_request_max_chars(
            manifest[candidate_key]
        )
    if not args.label.replace("-", "").replace("_", "").isalnum():
        parser.error("Invalid run label")
    destination = manifest_path.parent / f"{args.case}-{args.label}.json"
    if not destination.resolve().is_relative_to(manifest_path.parent):
        parser.error("Report must remain inside the experiment directory")
    with destination.open("x", encoding="utf-8") as handle:
        handle.write("[]\n")
    data_root = project / "data"
    database = Database(data_root / "podcast-news-lab.sqlite3")
    persistence = EpisodePersistence(database, data_root)
    episode_id = case["episode_id"]
    path = persistence.corrected_path(episode_id)
    if hashlib.sha256(path.read_bytes()).hexdigest() != case["source_sha256"]:
        raise ValueError("Frozen source changed; refuse to run")
    providers = AIProviderService(
        AIProviderStore(database), MacKeychainSecretStore(data_root / "secrets/ai-provider.key")
    )
    provider = providers.public_profile(manifest["provider_id"])
    if provider["model"] != manifest["model"] or not provider["enabled"]:
        raise ValueError("Selected model changed or provider disabled; refuse to run")
    runs = AIRunService(AIRunStore(database), providers, data_root)
    boundary = AICompatibilityBoundary(providers, runs)
    benchmark = BenchmarkRuns(
        runs, destination, budget,
        expected_prompt_versions={
            "knowledge.plan": manifest[candidate_key]["plan_version"],
            "knowledge": manifest[candidate_key]["knowledge_version"],
            "knowledge.plan.review": "episode-chapter-outline-review-v1-topic-coverage",
        } if candidate_key else None,
    )
    run_candidate = (
        FrozenPlanReplay(benchmark, load_frozen_planner(root, case, manifest["model"]))
        if args.reuse_frozen_plan else benchmark
    )
    complete_segments = (
        persistence.transcript_segments(episode_id) if args.complete_source_text else None
    )
    if complete_segments is not None:
        segment_hash = hashlib.sha256(json.dumps(
            complete_segments, ensure_ascii=False, sort_keys=True,
        ).encode()).hexdigest()
        if segment_hash != case.get("source_segments_sha256"):
            raise ValueError("Frozen complete source segments changed; no request sent")
    service = EpisodeKnowledgeService(
        database,
        data_root,
        episode_loader=persistence.episode_row,
        corrected_path=persistence.corrected_path,
        configured_provider=lambda provider_id: boundary.configured(provider_id=provider_id),
        get_prompt=lambda task: get_prompt(
            task, args.version if task == "episode.knowledge" else None
        ),
        run_ai=(
            PlannedKnowledgeGeneration(
                run_candidate,
                path.read_text(encoding="utf-8"),
                complete_source_segments=complete_segments,
                output_design=args.output_design,
                output_token_evidence=args.token_evidence,
                output_token_evidence_v2=args.token_evidence_v2,
                output_token_evidence_v3=args.token_evidence_v3,
                output_token_evidence_v4=args.token_evidence_v4,
                output_token_evidence_v5=args.token_evidence_v5,
                output_token_evidence_v6=args.token_evidence_v6,
                output_token_evidence_v7=args.token_evidence_v7,
                source_bounded_evidence=args.source_bounded_evidence,
                evidence_excerpts=args.evidence_excerpts,
                editorial_plan_v14=(
                    args.token_evidence_v5
                    and not args.editorial_plan_v15
                    and not args.editorial_plan_v16
                    and not args.editorial_plan_v17
                    and not args.editorial_plan_v18
                    and not args.editorial_plan_v19
                    and not args.editorial_plan_v20
                ),
                editorial_plan_v15=args.editorial_plan_v15,
                editorial_plan_v16=args.editorial_plan_v16,
                editorial_plan_v17=(
                    args.editorial_plan_v17
                    or (
                        args.token_evidence_v6
                        and not args.editorial_plan_v15
                        and not args.editorial_plan_v16
                        and not args.editorial_plan_v18
                        and not args.editorial_plan_v19
                        and not args.editorial_plan_v20
                    )
                ),
                editorial_plan_v18=args.editorial_plan_v18,
                editorial_plan_v19=args.editorial_plan_v19,
                editorial_plan_v20=args.editorial_plan_v20,
                editorial_plan_v23=args.editorial_plan_v23,
                editorial_plan_v24=args.editorial_plan_v24,
                editorial_plan_v25=args.editorial_plan_v25,
                editorial_plan_v26=args.editorial_plan_v26,
                editorial_fact_density_v1=args.editorial_fact_density_v1,
                editorial_fact_density_v2=args.editorial_fact_density_v2,
                editorial_field_coverage_v1=args.editorial_field_coverage_v1,
                ledger_aware_render_v1=args.ledger_aware_render_v1,
                independent_story_selection=args.independent_story_selection,
                claim_grounding=args.claim_grounding_v1,
                topic_ledger=args.topic_ledger,
                planner_coverage_review=args.planner_coverage_review,
                evidence_budget_v1=args.evidence_budget_v1,
                evidence_budget_v2=args.evidence_budget_v2,
                outline_first=args.outline_first
                or args.source_evidence
                or args.source_evidence_v2
                or args.source_evidence_v3
                or args.source_evidence_v4
                or args.source_evidence_v5
                or args.source_evidence_v6
                or args.source_evidence_v7
                or args.source_evidence_v8
                or args.source_evidence_v9
                or args.source_evidence_v10
                or args.source_evidence_v11
                or args.source_evidence_v12
                or args.source_evidence_v13
                or args.source_evidence_v14
                or args.source_evidence_v15
                or args.editorial_plan_v16
                or args.editorial_plan_v17
                or args.editorial_plan_v18
                or args.editorial_plan_v19
                or args.editorial_plan_v20
                or args.editorial_plan_v23
                or args.editorial_plan_v24
                or args.editorial_plan_v25
                or args.editorial_plan_v26
                or args.token_evidence_v2
                or args.token_evidence_v3
                or args.token_evidence_v4,
                source_evidence_v10=args.source_evidence_v10,
                source_evidence_v11=args.source_evidence_v11,
                source_evidence_v12=args.source_evidence_v12,
                source_evidence_v13=args.source_evidence_v13 or args.source_evidence_v14,
                source_evidence_v14=args.source_evidence_v14,
                source_evidence_v15=args.source_evidence_v15,
                source_evidence_v6=(
                    args.source_evidence_v6
                    or args.source_evidence_v7
                    or args.source_evidence_v8
                    or args.source_evidence_v9
                ),
                source_evidence_v7=(
                    args.source_evidence_v7
                    or args.source_evidence_v8
                    or args.source_evidence_v9
                ),
                source_evidence=(
                    args.source_evidence
                    or args.source_evidence_v2
                    or args.source_evidence_v3
                    or args.source_evidence_v4
                    or args.source_evidence_v5
                    or args.source_evidence_v6
                    or args.source_evidence_v7
                    or args.source_evidence_v8
                    or args.source_evidence_v9
                ),
                source_evidence_v2=(
                    args.source_evidence_v2
                    or args.source_evidence_v3
                    or args.source_evidence_v4
                    or args.source_evidence_v5
                    or args.source_evidence_v6
                    or args.source_evidence_v7
                    or args.source_evidence_v8
                    or args.source_evidence_v9
                ),
                source_evidence_v3=(
                    args.source_evidence_v3
                    or args.source_evidence_v4
                    or args.source_evidence_v5
                    or args.source_evidence_v6
                    or args.source_evidence_v7
                    or args.source_evidence_v8
                    or args.source_evidence_v9
                ),
                source_evidence_v4=(
                    args.source_evidence_v4
                    or args.source_evidence_v5
                    or args.source_evidence_v6
                    or args.source_evidence_v7
                    or args.source_evidence_v8
                    or args.source_evidence_v9
                ),
                source_evidence_v5=(
                    args.source_evidence_v5
                    or args.source_evidence_v6
                    or args.source_evidence_v7
                    or args.source_evidence_v8
                    or args.source_evidence_v9
                ),
                source_evidence_v8=args.source_evidence_v8 or args.source_evidence_v9,
                source_evidence_v9=args.source_evidence_v9,
            )
            if args.chapter_planning
            or args.outline_first
            or args.source_evidence
            or args.source_evidence_v2
            or args.source_evidence_v3
            or args.source_evidence_v4
            or args.source_evidence_v5
            or args.source_evidence_v6
            or args.source_evidence_v7
            or args.source_evidence_v8
            or args.source_evidence_v9
            or args.source_evidence_v10
                or args.source_evidence_v11
                or args.source_evidence_v12
                or args.source_evidence_v13
                or args.source_evidence_v14
                or args.source_evidence_v15
                or args.token_evidence_v3
                or args.token_evidence_v4
                or args.token_evidence_v5
                or args.token_evidence_v6
                or args.editorial_plan_v17
                or args.editorial_plan_v18
                or args.editorial_plan_v19
                or args.editorial_plan_v20
                or args.evidence_budget_v2
            else benchmark
        ),
        detect_language=detect_transcript_language,
        language_instructions=episode_knowledge_language_instructions,
        plain_text=plain_text,
        transcript_segments=persistence.transcript_segments,
        single_request_max_chars=single_request_max_chars,
        source_evidence_anchors=(
            args.source_evidence_v6
            or args.source_evidence_v7
            or args.source_evidence_v8
            or args.source_evidence_v9
            or args.source_evidence_v10
            or args.source_evidence_v11
            or args.source_evidence_v12
            or args.source_evidence_v13
            or args.source_evidence_v14
            or args.source_evidence_v15
            or args.editorial_plan_v16
            or args.token_evidence_v3
            or args.token_evidence_v2
            or args.token_evidence_v4
            or args.token_evidence_v5
            or args.token_evidence_v6
            or args.editorial_plan_v17
            or args.editorial_plan_v18
            or args.editorial_plan_v19
            or args.editorial_plan_v20
            or args.editorial_plan_v23
            or args.editorial_plan_v24
            or args.editorial_plan_v25
            or args.editorial_plan_v26
            or args.evidence_budget_v2
        ),
    )
    before = persistence.latest_ai_output(episode_id, "knowledge")
    print(json.dumps({"case": args.case, "model": provider["model"], "started": True}), flush=True)
    try:
        result = service.generate(episode_id, provider_id=provider["id"])
        print(json.dumps({k: result[k] for k in ("run_id", "latency_ms", "usage")}), flush=True)
    finally:
        if persistence.latest_ai_output(episode_id, "knowledge") != before:
            raise RuntimeError("Published knowledge changed during benchmark")
        print(json.dumps({"report": str(destination), "published_knowledge_unchanged": True}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
