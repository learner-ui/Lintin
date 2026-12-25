"""Run a mature source-window candidate on a reserve transcript only.

The reserve transcript is an input source, never a generated answer. This
script writes only benchmark AI-run audit files and checks that published
knowledge is unchanged.
"""

from __future__ import annotations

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
from podcast_news_lab.episodes.knowledge_planning import PlannedKnowledgeGeneration
from podcast_news_lab.episodes.knowledge_service import EpisodeKnowledgeService
from podcast_news_lab.episodes.persistence import EpisodePersistence
from podcast_news_lab.knowledge_benchmark import BenchmarkRuns, GenerationBudget
from podcast_news_lab.presentation import plain_text
from podcast_news_lab.prompt_registry import episode_knowledge_language_instructions, get_prompt
from podcast_news_lab.transcript_cleanup_rules import detect_transcript_language


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run_reserve_generation(service, persistence, *, episode_id, provider_id, destination):
    """Check publication on successful and rejected benchmark attempts alike."""

    before = persistence.latest_ai_output(episode_id, "knowledge")
    try:
        return service.generate(episode_id, provider_id=provider_id)
    finally:
        after = persistence.latest_ai_output(episode_id, "knowledge")
        unchanged = after == before
        print(
            json.dumps({"published_knowledge_unchanged": unchanged, "report": str(destination)}),
            flush=True,
        )
        if not unchanged:
            raise RuntimeError("Reserve benchmark changed published episode knowledge")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--allow-paid-text-generation", action="store_true")
    args = parser.parse_args()
    if not args.allow_paid_text_generation:
        parser.error("Explicit paid text generation authorization is required")
    root = Path(__file__).resolve().parents[2]
    manifest_path = args.manifest.resolve()
    if not manifest_path.is_relative_to(root / "benchmarks/prompts/local"):
        parser.error("Reserve manifest must remain under ignored local storage")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if len(manifest.get("cases", [])) != 1:
        parser.error("Reserve benchmark requires exactly one case")
    case = manifest["cases"][0]
    experiment = manifest_path.parent
    transcript_path = (experiment / case["transcript_file"]).resolve()
    segments_path = (experiment / case["segments_file"]).resolve()
    if not transcript_path.is_relative_to(experiment) or not segments_path.is_relative_to(
        experiment
    ):
        parser.error("Reserve inputs must remain inside the experiment")
    if (
        _sha(transcript_path) != case["transcript_sha256"]
        or _sha(segments_path) != case["segments_sha256"]
    ):
        raise ValueError("Reserve input changed; no request sent")
    segments = json.loads(segments_path.read_text(encoding="utf-8"))
    transcript = transcript_path.read_text(encoding="utf-8")
    data_root = root / "data"
    database = Database(data_root / "podcast-news-lab.sqlite3")
    providers = AIProviderService(
        AIProviderStore(database), MacKeychainSecretStore(data_root / "secrets/ai-provider.key")
    )
    provider = providers.public_profile(manifest["provider_id"])
    if not provider["enabled"] or provider["model"] != manifest["model"]:
        raise ValueError("Reserve provider changed; no request sent")
    runs = AIRunService(AIRunStore(database), providers, data_root)
    boundary = AICompatibilityBoundary(providers, runs)
    destination = experiment / f"{case['case_id']}-r1.json"
    with destination.open("x", encoding="utf-8") as handle:
        handle.write("[]\n")
    benchmark = BenchmarkRuns(
        runs,
        destination,
        GenerationBudget(experiment, [case["case_id"]], manifest["max_generation_calls"]),
        expected_prompt_versions={
            "knowledge.plan": manifest["plan_version"],
            "knowledge": manifest["knowledge_version"],
        },
    )
    planned = PlannedKnowledgeGeneration(
        benchmark,
        transcript,
        complete_source_segments=segments,
        output_token_evidence_v7=True,
        source_evidence_v15=True,
        source_bounded_evidence=True,
        evidence_excerpts=True,
        editorial_plan_v24=True,
        topic_ledger=True,
        editorial_fact_density_v2=True,
    )
    episode = {
        "title": case["title"],
        "podcast_title": case["podcast_title"],
        "podcast_author": case.get("podcast_author", ""),
        "description": "",
        "duration_seconds": case["duration_seconds"],
    }
    service = EpisodeKnowledgeService(
        database,
        data_root,
        episode_loader=lambda _episode_id: episode,
        corrected_path=lambda _episode_id: transcript_path,
        configured_provider=lambda provider_id: boundary.configured(provider_id=provider_id),
        get_prompt=lambda task: get_prompt(task),
        run_ai=planned,
        detect_language=detect_transcript_language,
        language_instructions=episode_knowledge_language_instructions,
        plain_text=plain_text,
        transcript_segments=lambda _episode_id: segments,
        source_evidence_anchors=True,
    )
    episode_id = int(case["episode_id"])
    print(json.dumps({"case": case["case_id"], "started": True}), flush=True)
    result = run_reserve_generation(
        service,
        EpisodePersistence(database, data_root),
        episode_id=episode_id,
        provider_id=provider["id"],
        destination=destination,
    )
    print(json.dumps({"run_id": result["run_id"], "usage": result.get("usage")}), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
