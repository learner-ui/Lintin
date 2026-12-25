"""Frozen spine experiments using the existing provider, audit and call-budget owners."""

import argparse
import hashlib
import json
from pathlib import Path

from podcast_news_lab.ai.compatibility import AICompatibilityBoundary
from podcast_news_lab.ai.provider_service import AIProviderService
from podcast_news_lab.ai.provider_store import AIProviderStore
from podcast_news_lab.ai.run_service import AIRunService
from podcast_news_lab.ai.run_store import AIRunStore
from podcast_news_lab.ai_provider import MacKeychainSecretStore
from podcast_news_lab.db import Database
from podcast_news_lab.episodes.knowledge_service import EpisodeKnowledgeService
from podcast_news_lab.episodes.persistence import EpisodePersistence
from podcast_news_lab.knowledge_benchmark import BenchmarkRuns, GenerationBudget
from podcast_news_lab.presentation import plain_text
from podcast_news_lab.prompt_registry import episode_knowledge_language_instructions, get_prompt
from podcast_news_lab.transcript_cleanup_rules import detect_transcript_language


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def frozen_reuse_stages(directory: Path, manifest: dict, case_id: str, label: str) -> list[dict]:
    """Load only explicitly frozen stages; exact request identity is checked at use."""
    entry = manifest.get("reuse_stages", {}).get(f"{case_id}-{label}")
    if entry is None:
        return []
    path = (directory / entry["file"]).resolve()
    if (not path.is_relative_to(directory.resolve())
            or sha(path.read_bytes()) != entry["sha256"]):
        raise ValueError("Frozen reusable stage changed")
    stages = json.loads(path.read_text())
    if not isinstance(stages, list) or any(
        not isinstance(s, dict) or s.get("episode_id") != int(case_id)
        or s.get("model") != manifest["model"] or s.get("status") != "SUCCEEDED"
        or s.get("valid") is not True or not s.get("run_id")
        or s.get("task") not in {"benchmark.knowledge.plan", "benchmark.knowledge.draft",
                                "benchmark.knowledge.edit"}
        for s in stages
    ):
        raise ValueError("Reusable stages must be successful intermediate runs for this episode")
    return stages


def validate_snapshot(project: Path, directory: Path, manifest: dict, case: dict) -> dict:
    """Fail before provider access if code, prompts or frozen inputs drift."""
    for relative, fingerprint in manifest["source_files"].items():
        path = (project / relative).resolve()
        if not path.is_relative_to(project / "src") or sha(path.read_bytes()) != fingerprint:
            raise ValueError(f"Frozen implementation changed: {relative}")
    prompts = {}
    for stage, identity in manifest["prompts"].items():
        definition = get_prompt(identity["prompt_id"], identity["version"])
        content = json.dumps({"system": definition.system_template,
                              "user": definition.user_template}, ensure_ascii=False).encode()
        if sha(content) != identity["template_sha256"]:
            raise ValueError("Frozen prompt changed")
        prompts[stage] = definition
    for key in ("transcript", "segments", "episode"):
        path = (directory / case[f"{key}_file"]).resolve()
        if not path.is_relative_to(directory) or sha(path.read_bytes()) != case[f"{key}_sha256"]:
            raise ValueError(f"Frozen {key} changed")
    return prompts


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--case", required=True)
    parser.add_argument("--label", required=True)
    parser.add_argument("--allow-paid-text-generation", action="store_true")
    args = parser.parse_args()
    if not args.allow_paid_text_generation:
        parser.error("Explicit paid text generation authorization is required")
    project = Path(__file__).resolve().parents[2]
    directory = args.manifest.resolve().parent
    if not directory.is_relative_to(project / "benchmarks/prompts/local"):
        parser.error("Experiment must remain in ignored local benchmark storage")
    manifest = json.loads(args.manifest.read_text())
    case = next(item for item in manifest["cases"] if item["case_id"] == args.case)
    if not args.label.replace("-", "").isalnum():
        parser.error("Invalid trial label")
    prompts = validate_snapshot(project, directory, manifest, case)
    prior_stages = frozen_reuse_stages(directory, manifest, args.case, args.label)
    source = directory / case["transcript_file"]
    segments = json.loads((directory / case["segments_file"]).read_text())
    episode = json.loads((directory / case["episode_file"]).read_text())
    data_root = project / "data"
    database = Database(data_root / "podcast-news-lab.sqlite3")
    persistence = EpisodePersistence(database, data_root)
    providers = AIProviderService(AIProviderStore(database),
                                 MacKeychainSecretStore(data_root / "secrets/ai-provider.key"))
    provider = providers.public_profile(manifest["provider_id"])
    if not provider["enabled"] or provider["model"] != manifest["model"]:
        raise ValueError("Frozen provider changed")
    destination = directory / f"{args.case}-{args.label}.json"
    with destination.open("x") as handle:
        handle.write("[]\n")
    runs = AIRunService(AIRunStore(database), providers, data_root)
    boundary = AICompatibilityBoundary(providers, runs)
    final_prompt = prompts.get("summary", prompts.get("review", prompts["render"]))
    expected_versions = {"knowledge.plan": prompts["plan"].version,
                         "knowledge": final_prompt.version}
    if "review" in prompts:
        expected_versions["knowledge.draft"] = prompts["render"].version
    if "edit" in prompts:
        expected_versions["knowledge.edit"] = prompts["edit"].version
        expected_versions["knowledge.summary"] = prompts["summary"].version
        expected_versions["knowledge"] = (
            prompts["summary"].version
            if "direct_final_overview" in prompts["summary"].constraints
            else prompts["edit"].version
        )
    benchmark = BenchmarkRuns(runs, destination, GenerationBudget(
        directory, [item["case_id"] for item in manifest["cases"]],
        manifest["max_generation_calls"],
    ), expected_prompt_versions=expected_versions)

    def reusable_runs(**kwargs):
        fingerprint = sha(f"{kwargs['system']}\n\n{kwargs['user']}".encode())
        return [{"id": attempt["run_id"], "output_json": attempt["output"]}
                for attempt in [*prior_stages, *benchmark.attempts]
                if attempt["task"] == "benchmark." + kwargs["task"]
                and attempt["status"] == "SUCCEEDED"
                and attempt["input_sha256"] == fingerprint
                and attempt["prompt_version"] == kwargs["prompt_version"]]

    service = EpisodeKnowledgeService(
        database, data_root, episode_loader=lambda _: episode,
        corrected_path=lambda _: source,
        configured_provider=lambda provider_id: boundary.configured(provider_id=provider_id),
        get_prompt=lambda task: prompts[task.rsplit(".", 1)[-1]],
        run_ai=benchmark, detect_language=detect_transcript_language,
        language_instructions=episode_knowledge_language_instructions,
        plain_text=plain_text, transcript_segments=lambda _: segments, spine_for_gemini=True,
    )
    service.spine_generation.reusable_runs = reusable_runs
    before = persistence.latest_ai_output(case["episode_id"], "knowledge")
    result = None
    try:
        for trial in range(manifest["attempts_per_trial"]):
            try:
                result = service.generate(case["episode_id"], provider_id=provider["id"])
                break
            except (ValueError, RuntimeError) as exc:
                print(json.dumps({"case": args.case, "attempt": trial + 1,
                                  "error_type": type(exc).__name__}), flush=True)
    finally:
        unchanged = persistence.latest_ai_output(case["episode_id"], "knowledge") == before
        print(json.dumps({"case": args.case, "completed": result is not None,
                          "published_knowledge_unchanged": unchanged,
                          "report": str(destination)}), flush=True)
        if not unchanged:
            raise RuntimeError("Published knowledge changed during isolated experiment")
    return 0 if result else 1


if __name__ == "__main__":
    raise SystemExit(main())
