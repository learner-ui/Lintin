"""Compare CPA models on identical frozen takeaway requests without profile writes."""

from __future__ import annotations

import argparse
import hashlib
import json
from dataclasses import replace
from pathlib import Path

from podcast_news_lab.ai.provider_service import AIProviderService, ConfiguredAIProvider
from podcast_news_lab.ai.provider_store import AIProviderStore
from podcast_news_lab.ai.run_service import AIRunService
from podcast_news_lab.ai.run_store import AIRunStore
from podcast_news_lab.ai_provider import MacKeychainSecretStore
from podcast_news_lab.db import Database
from podcast_news_lab.episodes.persistence import EpisodePersistence
from podcast_news_lab.knowledge_benchmark import BenchmarkRuns, GenerationBudget

from .takeaways_lab import ROOT, save, select_verbatim, validate_takeaways


class ReplayProvider(AIProviderService):
    """Change only the in-memory request model and matching run audit identity."""

    replay_model: str

    def configured(self, **kwargs) -> ConfiguredAIProvider:
        original = super().configured(**kwargs)
        return replace(
            original,
            settings=replace(original.settings, model=self.replay_model),
            profile={**original.profile, "model": self.replay_model},
        )


def run(directories: list[Path], destination: Path, model: str, stage: str) -> None:
    destination = destination.resolve()
    if not destination.is_relative_to(ROOT / "benchmarks/prompts/local"):
        raise ValueError("Replay destination must be local")
    database = Database(ROOT / "data/podcast-news-lab.sqlite3")
    providers = ReplayProvider(
        AIProviderStore(database), MacKeychainSecretStore(ROOT / "data/secrets/ai-provider.key")
    )
    providers.replay_model = model
    before_profile = providers.public_profile(7)
    if not before_profile["enabled"] or model not in providers.list_models(7)["models"]:
        raise ValueError("Requested CPA model is unavailable")
    persistence = EpisodePersistence(database, ROOT / "data")
    requests = []
    for directory in directories:
        directory = directory.resolve()
        if not directory.is_relative_to(ROOT / "benchmarks/prompts/local"):
            raise ValueError("Only frozen local trials are allowed")
        manifest = json.loads((directory / "manifest.json").read_text())
        episode_id = manifest["episode_id"]
        for repeat in (1, 2):
            request = json.loads((directory / f"request-r{repeat}-{stage}.json").read_text())
            groups = json.loads((directory / f"groups-r{repeat}.json").read_text())
            candidates = (
                json.loads((directory / f"plan-r{repeat}.json").read_text())["findings"]
                if stage == "takeaways.select"
                else []
            )
            requests.append(
                {
                    "episode_id": episode_id,
                    "repeat": repeat,
                    "request": request,
                    "source_directory": str(directory),
                    "groups": groups,
                    "candidates": candidates,
                    "prompt": manifest["prompts"][stage],
                    "source_sha256": manifest["source_sha256"],
                    "request_sha256": hashlib.sha256(
                        f"{request['system']}\n\n{request['user']}".encode()
                    ).hexdigest(),
                    "published_before": persistence.latest_ai_output(episode_id, "knowledge"),
                }
            )
    destination.mkdir(exist_ok=False)
    save(destination / "frozen-requests.json", requests)
    save(
        destination / "manifest.json",
        {
            "model": model,
            "provider_id": 7,
            "stage": stage,
            "max_calls": len(requests),
            "original_profile": before_profile,
            "reference_in_generation": False,
            "identical_prompts_and_inputs": True,
            "cost": None,
            "source_snapshots": {
                str(path.relative_to(ROOT)): hashlib.sha256(path.read_bytes()).hexdigest()
                for path in (
                    Path(__file__),
                    ROOT / "src/podcast_news_lab/ai/run_service.py",
                    ROOT / "src/podcast_news_lab/ai_provider.py",
                )
            },
        },
    )
    for path in (
        Path(__file__),
        ROOT / "src/podcast_news_lab/ai/run_service.py",
        ROOT / "src/podcast_news_lab/ai_provider.py",
    ):
        target = destination / "snapshot" / path.relative_to(ROOT)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(path.read_bytes())
    budget = GenerationBudget(destination, [str(r["episode_id"]) for r in requests], len(requests))
    for row in requests:
        episode_id, repeat = row["episode_id"], row["repeat"]
        benchmark = BenchmarkRuns(
            AIRunService(AIRunStore(database), providers, ROOT / "data"),
            destination / f"{episode_id}-r{repeat}.json",
            budget,
            expected_prompt_versions={stage: row["prompt"]["version"]},
        )
        audit = {"status": "FAILED", "cost": None}
        try:
            result = benchmark(
                task=stage,
                episode_id=episode_id,
                provider_id=7,
                system=row["request"]["system"],
                user=row["request"]["user"],
                citations=[],
                json_output=True,
                provider_json_format=True,
                prompt_version=row["prompt"]["version"],
                output_validator=(lambda value, row=row: select_verbatim(value, row["candidates"]))
                if stage == "takeaways.select"
                else (lambda value, row=row: validate_takeaways(value, row["groups"])),
            )
            save(destination / f"result-{episode_id}-r{repeat}.json", result["output"])
            audit["status"] = "SUCCEEDED"
        except Exception as exc:
            audit["error_type"] = type(exc).__name__
        finally:
            audit["published_unchanged"] = (
                persistence.latest_ai_output(episode_id, "knowledge") == row["published_before"]
            )
            audit["provider_unchanged"] = providers.public_profile(7) == before_profile
            save(destination / f"audit-{episode_id}-r{repeat}.json", audit)
            print(json.dumps({"episode_id": episode_id, "repeat": repeat, **audit}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trial-directory", action="append", type=Path, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--stage", choices=("takeaways.select", "takeaways.extract"), required=True)
    parser.add_argument("--allow-paid-text-generation", action="store_true")
    args = parser.parse_args()
    if not args.allow_paid_text_generation:
        parser.error("Explicit text generation authorization required")
    run(args.trial_directory, args.destination, args.model, args.stage)
