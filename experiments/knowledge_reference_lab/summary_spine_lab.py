"""Freeze summary information selection, then repeat prose rendering in isolation."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path
from typing import Any

from podcast_news_lab.ai.provider_service import AIProviderService
from podcast_news_lab.ai.provider_store import AIProviderStore
from podcast_news_lab.ai.run_service import AIRunService
from podcast_news_lab.ai.run_store import AIRunStore
from podcast_news_lab.ai_provider import MacKeychainSecretStore
from podcast_news_lab.db import Database
from podcast_news_lab.episodes.persistence import EpisodePersistence
from podcast_news_lab.knowledge_benchmark import BenchmarkRuns, GenerationBudget
from podcast_news_lab.prompt_registry import get_prompt

from .summary_prompt_lab import _load_manifest, _resolve_source, _sha256, validate_summary_output

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DATA_ROOT = PROJECT_ROOT / "data"


def validate_summary_plan(output: Any) -> dict[str, Any]:
    """Validate the small, reusable selection contract before rendering."""

    if not isinstance(output, dict) or set(output) != {"summary_mode", "thesis", "units", "omit"}:
        raise ValueError("Summary plan must contain summary_mode, thesis, units and omit only")
    if output.get("summary_mode") not in {
        "feature_lead",
        "daily_digest",
        "single_thesis",
        "narrative_history",
        "english_interview",
    }:
        raise ValueError("Summary plan has an unknown summary_mode")
    if not isinstance(output.get("thesis"), str) or not output["thesis"].strip():
        raise ValueError("Summary plan thesis must be non-empty")
    units = output.get("units")
    if not isinstance(units, list) or not 3 <= len(units) <= 7:
        raise ValueError("Summary plan must contain 3 to 7 units")
    normalized_units: list[dict[str, Any]] = []
    for index, unit in enumerate(units, start=1):
        if not isinstance(unit, dict) or set(unit) != {"order", "role", "point", "priority"}:
            raise ValueError("Summary plan units have an invalid shape")
        if unit.get("order") != index:
            raise ValueError("Summary plan unit order must be contiguous")
        if unit.get("priority") not in {"must", "optional"}:
            raise ValueError("Summary plan unit priority is invalid")
        if not isinstance(unit.get("role"), str) or not unit["role"].strip():
            raise ValueError("Summary plan unit role must be non-empty")
        if not isinstance(unit.get("point"), str) or not unit["point"].strip():
            raise ValueError("Summary plan unit point must be non-empty")
        normalized_units.append(
            {
                "order": index,
                "role": unit["role"].strip(),
                "point": unit["point"].strip(),
                "priority": unit["priority"],
            }
        )
    omit = output.get("omit")
    if not isinstance(omit, list) or any(not isinstance(item, str) for item in omit):
        raise ValueError("Summary plan omit must be a string list")
    return {
        "summary_mode": output["summary_mode"],
        "thesis": output["thesis"].strip(),
        "units": normalized_units,
        "omit": [item.strip() for item in omit if item.strip()],
    }


def validate_summary_render_output(
    output: Any, metadata: dict[str, Any], *, calibrated: bool = False
) -> dict[str, str]:
    """Apply profile editorial bounds and return the canonical summary object."""

    result = validate_summary_output(output)
    summary = result["summary"]
    mode = metadata.get("summary_mode")
    language = metadata.get("language", "zh")
    if language == "en" or mode == "english_interview":
        word_count = len(re.findall(r"[A-Za-z]+(?:['-][A-Za-z]+)*", summary))
        minimum, maximum = (115, 140) if calibrated else (105, 155)
        if not minimum <= word_count <= maximum:
            raise ValueError(
                f"summary has {word_count} English words; expected {minimum}-{maximum} for "
                "english_interview"
            )
        sentence_count = summary.count(".")
    else:
        bounds = (
            {
                "feature_lead": (220, 285),
                "daily_digest": (285, 375),
                "single_thesis": (220, 345),
                "narrative_history": (240, 320),
            }
            if calibrated
            else {
                "feature_lead": (220, 300),
                "daily_digest": (280, 390),
                "single_thesis": (220, 300),
                "narrative_history": (240, 320),
            }
        )
        minimum, maximum = bounds.get(str(mode), (220, 390))
        if not minimum <= len(summary) <= maximum:
            raise ValueError(
                f"summary has {len(summary)} Chinese characters; expected "
                f"{minimum}-{maximum} for {mode}"
            )
        sentence_count = summary.count("。")
    if not 4 <= sentence_count <= 6:
        raise ValueError(f"summary has {sentence_count} sentences; expected 4-6")
    if summary.count("；") + summary.count(";") > 1:
        raise ValueError("summary uses more than one semicolon")
    return result


def _render_feedback(error: ValueError) -> str:
    """Turn an editorial bound failure into a concise retry instruction."""

    return (
        "【摘要篇幅复核】上一份摘要未符合当前模式的软篇幅或句法范围："
        f"{error}\n请在同一 locked_summary_plan 下合并重复细节，只保留 must unit 的核心判断，"
        "不要新增对象、数字或原因，重新输出完整 JSON。"
    )


def _load_candidate_prompt(candidate: dict[str, Any], role: str):
    definition = candidate.get(role)
    if not isinstance(definition, dict):
        raise ValueError(f"Summary candidate is missing {role} prompt")
    prompt_id = definition.get("prompt_id")
    version = definition.get("prompt_version")
    if not isinstance(prompt_id, str) or not isinstance(version, str):
        raise ValueError(f"Summary {role} prompt identity is invalid")
    prompt = get_prompt(prompt_id, version)
    template_hash = definition.get("template_sha256")
    digest = hashlib.sha256(
        f"{prompt.system_template}\n\n{prompt.user_template}".encode()
    ).hexdigest()
    if not isinstance(template_hash, str) or digest != template_hash:
        raise ValueError(f"Summary {role} prompt changed; refuse generation")
    implementation_hashes = definition.get("implementation_hashes", {})
    if not isinstance(implementation_hashes, dict):
        raise ValueError(f"Summary {role} implementation hashes are invalid")
    for relative, expected in implementation_hashes.items():
        path = (PROJECT_ROOT / str(relative)).resolve()
        if not path.is_relative_to(PROJECT_ROOT / "src") and not path.is_relative_to(
            PROJECT_ROOT / "experiments"
        ):
            raise ValueError("Summary implementation must stay inside project source")
        if not path.is_file() or _sha256(path) != expected:
            raise ValueError(f"Summary implementation changed: {relative}")
    return prompt


def _metadata(case: dict[str, Any], episode: Any) -> dict[str, Any]:
    return {
        "episode_id": int(case["episode_id"]),
        "title": str(episode["title"]),
        "podcast": str(episode["podcast_title"]),
        "duration_seconds": episode["duration_seconds"],
        "content_profile": case.get("content_profile"),
        "summary_mode": case.get("summary_mode"),
        "language": case.get("language", "zh"),
        "source_kind": case.get("source_kind", "local_corrected"),
        "reference_episode_id": case.get("reference_episode_id"),
    }


def run(
    manifest_path: Path,
    *,
    case_id: str,
    label: str,
    renders: int,
    allow_paid: bool,
) -> int:
    if not allow_paid:
        raise ValueError("Explicit --allow-paid-text-generation is required")
    if type(renders) is not int or not 1 <= renders <= 4:
        raise ValueError("renders must be between 1 and 4")
    manifest = _load_manifest(manifest_path)
    case = next((row for row in manifest["cases"] if row.get("case_id") == case_id), None)
    if not isinstance(case, dict):
        raise ValueError(f"Unknown summary case: {case_id}")
    if not label.replace("-", "").replace("_", "").isalnum():
        raise ValueError("Invalid summary spine trial label")
    candidate = manifest["candidate"]
    plan_prompt = _load_candidate_prompt(candidate, "plan")
    render_prompt = _load_candidate_prompt(candidate, "render")
    source_path = _resolve_source(case)
    destination = manifest_path.resolve().parent / f"{case_id}-{label}.json"
    if destination.exists():
        raise ValueError(f"Summary spine trial already exists: {destination}")
    destination.write_text("[]\n", encoding="utf-8")
    database = Database(DATA_ROOT / "podcast-news-lab.sqlite3")
    persistence = EpisodePersistence(database, DATA_ROOT)
    episode = persistence.episode_row(int(case["episode_id"]))
    providers = AIProviderService(
        AIProviderStore(database), MacKeychainSecretStore(DATA_ROOT / "secrets/ai-provider.key")
    )
    provider = providers.public_profile(manifest["provider_id"])
    if not provider.get("enabled") or provider.get("model") != manifest["model"]:
        raise ValueError("Frozen summary provider changed or is disabled")
    runs = AIRunService(AIRunStore(database), providers, DATA_ROOT)
    benchmark = BenchmarkRuns(
        runs,
        destination,
        GenerationBudget(
            destination.parent,
            [str(row["case_id"]) for row in manifest["cases"]],
            int(manifest["max_generation_calls"]),
        ),
        expected_prompt_versions={
            "summary.plan": plan_prompt.version,
            "summary.render": render_prompt.version,
        },
    )
    metadata = _metadata(case, episode)
    transcript = source_path.read_text(encoding="utf-8")
    calibrated = render_prompt.version in {
        "episode-summary-render-v3-reference-calibrated-compression",
        "episode-summary-render-v4-balanced-calibrated-compression",
        "episode-summary-render-v5-final-calibrated-compression",
        "episode-summary-render-v6-budgeted-final-compression",
    }
    plan_rendered = plan_prompt.render(
        source_meta_json=json.dumps(metadata, ensure_ascii=False), transcript=transcript
    )
    before = persistence.latest_ai_output(int(case["episode_id"]), "knowledge")
    try:
        plan_result = benchmark(
            task="summary.plan",
            episode_id=int(case["episode_id"]),
            provider_id=int(provider["id"]),
            system=plan_rendered.system,
            user=plan_rendered.user,
            citations=[metadata],
            json_output=True,
            provider_json_format=True,
            prompt_version=plan_prompt.version,
            output_validator=validate_summary_plan,
        )
        plan = plan_result["output"]
        render_prompt_values = {
            "source_meta_json": json.dumps(metadata, ensure_ascii=False),
            "summary_plan_json": json.dumps(plan, ensure_ascii=False),
            "transcript": transcript,
        }
        render_request = render_prompt.render(**render_prompt_values)
        successes = 0
        for index in range(renders):
            request_user = render_request.user
            try:
                for attempt in range(2):
                    try:
                        benchmark(
                            task="summary.render",
                            episode_id=int(case["episode_id"]),
                            provider_id=int(provider["id"]),
                            system=render_request.system,
                            user=request_user,
                            citations=[
                                {
                                    **metadata,
                                    "summary_plan_run_id": plan_result["run_id"],
                                    "render_index": index,
                                    "render_attempt": attempt,
                                }
                            ],
                            json_output=True,
                            provider_json_format=True,
                            prompt_version=render_prompt.version,
                            output_validator=lambda output: validate_summary_render_output(
                                output, metadata, calibrated=calibrated
                            ),
                        )
                        successes += 1
                        break
                    except ValueError as exc:
                        if attempt == 1:
                            raise
                        request_user = f"{request_user}\n\n{_render_feedback(exc)}"
            except Exception as exc:
                print(json.dumps({"render_index": index, "error_type": type(exc).__name__}))
        if not successes:
            raise RuntimeError("No summary render succeeded")
        print(
            json.dumps(
                {
                    "plan_run_id": plan_result["run_id"],
                    "render_successes": successes,
                    "render_attempts": renders,
                    "report": str(destination),
                },
                ensure_ascii=False,
            )
        )
    finally:
        if persistence.latest_ai_output(int(case["episode_id"]), "knowledge") != before:
            raise RuntimeError("Published knowledge changed during summary spine experiment")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--case", required=True)
    parser.add_argument("--label", required=True)
    parser.add_argument("--renders", type=int, default=2)
    parser.add_argument("--allow-paid-text-generation", action="store_true")
    args = parser.parse_args()
    return run(
        args.manifest,
        case_id=args.case,
        label=args.label,
        renders=args.renders,
        allow_paid=args.allow_paid_text_generation,
    )


if __name__ == "__main__":
    raise SystemExit(main())
