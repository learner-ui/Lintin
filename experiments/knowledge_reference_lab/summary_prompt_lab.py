"""Run isolated summary-only prompt experiments against a managed transcript."""

from __future__ import annotations

import argparse
import hashlib
import json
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

PROJECT_ROOT = Path(__file__).resolve().parents[2]
LOCAL_BENCHMARK_ROOT = PROJECT_ROOT / "benchmarks/prompts/local"
DATA_ROOT = PROJECT_ROOT / "data"


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def validate_summary_output(output: Any) -> dict[str, str]:
    """Keep the summary experiment's output contract intentionally small."""

    if not isinstance(output, dict) or set(output) != {"summary"}:
        raise ValueError("Summary output must contain only the summary key")
    summary = output.get("summary")
    if not isinstance(summary, str) or not summary.strip():
        raise ValueError("Summary output must be a non-empty string")
    return {"summary": summary.strip()}


def _load_manifest(path: Path) -> dict[str, Any]:
    path = path.resolve()
    if not path.is_relative_to(LOCAL_BENCHMARK_ROOT) or path.name != "manifest.json":
        raise ValueError("Manifest must be inside benchmarks/prompts/local")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("cases"), list):
        raise ValueError("Summary manifest must contain a cases list")
    candidate = data.get("candidate")
    if not isinstance(candidate, dict):
        raise ValueError("Summary manifest must contain a candidate object")
    return data


def _resolve_source(case: dict[str, Any]) -> Path:
    relative = case.get("source_path")
    if not isinstance(relative, str) or not relative:
        raise ValueError("Summary case is missing source_path")
    path = (PROJECT_ROOT / relative).resolve()
    source_kind = case.get("source_kind", "local_corrected")
    if source_kind == "reference_transcript":
        allowed_root = LOCAL_BENCHMARK_ROOT / "reference-corpus"
    else:
        allowed_root = DATA_ROOT
    if not path.is_relative_to(allowed_root.resolve()) or not path.is_file():
        raise ValueError("Summary source must be an existing managed transcript file")
    expected = case.get("source_sha256")
    if not isinstance(expected, str) or _sha256(path) != expected:
        raise ValueError("Summary source changed; refuse generation")
    return path


def _load_prompt(candidate: dict[str, Any]):
    prompt_id = candidate.get("prompt_id")
    version = candidate.get("prompt_version")
    if not isinstance(prompt_id, str) or not isinstance(version, str):
        raise ValueError("Summary candidate is missing prompt identity")
    prompt = get_prompt(prompt_id, version)
    template_hash = candidate.get("template_sha256")
    rendered_templates = f"{prompt.system_template}\n\n{prompt.user_template}".encode()
    if (
        not isinstance(template_hash, str)
        or hashlib.sha256(rendered_templates).hexdigest() != template_hash
    ):
        raise ValueError("Summary prompt changed; refuse generation")
    implementation_hashes = candidate.get("implementation_hashes", {})
    if not isinstance(implementation_hashes, dict):
        raise ValueError("Summary candidate implementation hashes are invalid")
    for relative, expected in implementation_hashes.items():
        path = (PROJECT_ROOT / str(relative)).resolve()
        if not path.is_relative_to(PROJECT_ROOT / "src") and not path.is_relative_to(
            PROJECT_ROOT / "experiments"
        ):
            raise ValueError("Summary implementation must stay inside project source")
        if not path.is_file() or _sha256(path) != expected:
            raise ValueError(f"Summary implementation changed: {relative}")
    return prompt


def run(manifest_path: Path, *, case_id: str, label: str, allow_paid: bool) -> int:
    if not allow_paid:
        raise ValueError("Explicit --allow-paid-text-generation is required")
    manifest = _load_manifest(manifest_path)
    case = next((row for row in manifest["cases"] if row.get("case_id") == case_id), None)
    if not isinstance(case, dict):
        raise ValueError(f"Unknown summary case: {case_id}")
    if not label.replace("-", "").replace("_", "").isalnum():
        raise ValueError("Invalid summary trial label")
    candidate = manifest["candidate"]
    prompt = _load_prompt(candidate)
    source_path = _resolve_source(case)
    destination = manifest_path.resolve().parent / f"{case_id}-{label}.json"
    if destination.exists():
        raise ValueError(f"Summary trial already exists: {destination}")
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
        expected_prompt_versions={"summary": prompt.version},
    )
    metadata = {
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
    rendered = prompt.render(
        source_meta_json=json.dumps(metadata, ensure_ascii=False),
        transcript=source_path.read_text(encoding="utf-8"),
    )
    before = persistence.latest_ai_output(int(case["episode_id"]), "knowledge")
    try:
        result = benchmark(
            task="summary",
            episode_id=int(case["episode_id"]),
            provider_id=int(provider["id"]),
            system=rendered.system,
            user=rendered.user,
            citations=[metadata],
            json_output=True,
            provider_json_format=True,
            prompt_version=prompt.version,
            output_validator=validate_summary_output,
        )
        print(json.dumps({"run_id": result["run_id"], "report": str(destination)}))
    finally:
        if persistence.latest_ai_output(int(case["episode_id"]), "knowledge") != before:
            raise RuntimeError("Published knowledge changed during summary experiment")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--case", required=True)
    parser.add_argument("--label", required=True)
    parser.add_argument("--allow-paid-text-generation", action="store_true")
    args = parser.parse_args()
    return run(
        args.manifest,
        case_id=args.case,
        label=args.label,
        allow_paid=args.allow_paid_text_generation,
    )


if __name__ == "__main__":
    raise SystemExit(main())
