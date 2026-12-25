"""A three-stage summary trial using the existing provider and benchmark audit owners."""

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
from podcast_news_lab.episodes.summary_topics import (
    group_sources,
    source_catalog,
    validate_partition,
)
from podcast_news_lab.knowledge_benchmark import BenchmarkRuns, GenerationBudget

from .summary_prompt_lab import _load_manifest, _resolve_source, validate_summary_output
from .summary_spine_lab import DATA_ROOT, _load_candidate_prompt


def validate_digests(output: Any, groups: list[dict[str, Any]]) -> dict[str, Any]:
    if not isinstance(output, dict) or set(output) != {"topics"}:
        raise ValueError("Digests require topics only")
    topics = output["topics"]
    if not isinstance(topics, list):
        raise ValueError("Digests require a topic list")
    if [row.get("topic_id") for row in topics if isinstance(row, dict)] != [
        row["topic_id"] for row in groups
    ]:
        raise ValueError("Digests must retain all topic identities and order")
    for row in topics:
        if set(row) != {
            "topic_id",
            "core",
            "distinctive_detail",
            "meaning",
            "qualifications",
            "subtopics",
            "summary",
            "importance",
        }:
            raise ValueError("Digest shape is invalid")
        for key in ("core", "distinctive_detail", "meaning", "summary"):
            if not isinstance(row[key], str) or (
                key in {"core", "summary"} and not row[key].strip()
            ):
                raise ValueError(f"Digest {key} is invalid")
        if row["importance"] not in {"main", "brief"}:
            raise ValueError("Digest importance is invalid")
        if not isinstance(row["qualifications"], list) or any(
            not isinstance(item, str) for item in row["qualifications"]
        ):
            raise ValueError("Digest qualifications are invalid")
        if not isinstance(row["subtopics"], list) or any(
            not isinstance(item, dict)
            or set(item) != {"focus", "point"}
            or any(not isinstance(value, str) for value in item.values())
            for item in row["subtopics"]
        ):
            raise ValueError("Digest subtopics are invalid")
    return output


def _save(path: Path, value: Any) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def assemble_digest_sentences(output: Any, groups: list[dict[str, Any]]) -> dict[str, Any]:
    """Keep authored prose verbatim; topic bookkeeping does not prove semantic coverage."""
    if not isinstance(output, dict) or set(output) != {"sentences"}:
        raise ValueError("Ordered digest requires sentences only")
    sentences = output["sentences"]
    if not isinstance(sentences, list) or not sentences:
        raise ValueError("Ordered digest sentences are empty")
    topic_ids: list[str] = []
    for sentence in sentences:
        if not isinstance(sentence, dict) or set(sentence) != {"topic_ids", "text"}:
            raise ValueError("Ordered digest sentence shape is invalid")
        if not isinstance(sentence["text"], str) or not sentence["text"].strip():
            raise ValueError("Ordered digest text is empty")
        if not isinstance(sentence["topic_ids"], list) or not sentence["topic_ids"]:
            raise ValueError("Ordered digest sentence lacks topics")
        topic_ids.extend(sentence["topic_ids"])
    if topic_ids != [group["topic_id"] for group in groups]:
        raise ValueError("Ordered digest topics are missing, duplicated or reordered")
    return {"summary": "".join(sentence["text"] for sentence in sentences), "sentences": sentences}


def run(manifest_path: Path, *, case_id: str, label: str, allow_paid: bool) -> int:
    if not allow_paid:
        raise ValueError("Explicit --allow-paid-text-generation is required")
    manifest = _load_manifest(manifest_path)
    case = next(row for row in manifest["cases"] if row["case_id"] == case_id)
    if not label.replace("-", "").replace("_", "").isalnum():
        raise ValueError("Invalid trial label")
    frozen_topics = case.get("frozen_topics")
    roles = (
        (("compose",) if "digests" in frozen_topics else ("distill", "compose"))
        if frozen_topics
        else ("segment", "distill", "compose")
    )
    definitions = {role: _load_candidate_prompt(manifest["candidate"], role) for role in roles}
    ordered_digest = definitions["compose"].output_schema == "episode-summary-ordered-sentences-v1"
    if ordered_digest and case["source_metadata"].get("summary_mode") != "daily_digest":
        raise ValueError("Ordered digest candidate is limited to daily_digest")
    transcript = _resolve_source(case).read_text(encoding="utf-8")
    catalog = source_catalog(transcript)
    destination = manifest_path.resolve().parent / f"{case_id}-{label}.json"
    trial = destination.parent / f"trial-{case_id}-{label}"
    if destination.exists() or trial.exists():
        raise ValueError("Trial already exists; retain prior results")
    trial.mkdir()
    _save(destination, [])
    _save(trial / "source-catalog.json", catalog)
    database = Database(DATA_ROOT / "podcast-news-lab.sqlite3")
    persistence = EpisodePersistence(database, DATA_ROOT)
    providers = AIProviderService(
        AIProviderStore(database), MacKeychainSecretStore(DATA_ROOT / "secrets/ai-provider.key")
    )
    provider = providers.public_profile(manifest["provider_id"])
    if not provider.get("enabled") or provider.get("model") != manifest["model"]:
        raise ValueError("Frozen provider changed")
    benchmark = BenchmarkRuns(
        AIRunService(AIRunStore(database), providers, DATA_ROOT),
        destination,
        GenerationBudget(
            destination.parent,
            [row["case_id"] for row in manifest["cases"]],
            manifest["max_generation_calls"],
        ),
        expected_prompt_versions={
            f"summary.{role}": prompt.version for role, prompt in definitions.items()
        },
    )
    # Metadata comes from the frozen case, not mutable episode show notes or reference answers.
    metadata = case["source_metadata"]
    meta_json = json.dumps(metadata, ensure_ascii=False)
    before = persistence.latest_ai_output(case["episode_id"], "knowledge")
    audit: dict[str, Any] = {"status": "RUNNING", "cost": None, "retry_count": 0}

    def call(
        role: str,
        validator: Any,
        *,
        artifact_label: str | None = None,
        topic_id: str | None = None,
        **values: str,
    ) -> dict[str, Any]:
        definition = definitions[role]
        request = definition.render(source_meta_json=meta_json, **values)
        _save(
            trial / f"request-{artifact_label or role}.json",
            {
                "prompt_id": definition.prompt_id,
                "version": definition.version,
                "system": request.system,
                "user": request.user,
                "input_sha256": hashlib.sha256(
                    f"{request.system}\n\n{request.user}".encode()
                ).hexdigest(),
            },
        )
        result = benchmark(
            task=f"summary.{role}",
            episode_id=case["episode_id"],
            provider_id=provider["id"],
            system=request.system,
            user=request.user,
            citations=[{**metadata, **({"topic_id": topic_id} if topic_id else {})}],
            json_output=True,
            provider_json_format=True,
            prompt_version=definition.version,
            output_validator=validator,
        )
        print(json.dumps({"label": label, "stage": role, "run_id": result["run_id"]}), flush=True)
        return result["output"]

    try:
        if frozen_topics:
            partition = validate_partition(frozen_topics["partition"], catalog)
            audit["reused_stage_run_ids"] = frozen_topics["stage_run_ids"]
        else:
            partition = call(
                "segment",
                lambda value: validate_partition(value, catalog),
                source_catalog_json=json.dumps(catalog, ensure_ascii=False),
            )
        groups = group_sources(partition, catalog)
        _save(trial / "grouped-source.json", groups)
        grouped_json = json.dumps(groups, ensure_ascii=False)
        if frozen_topics and "digests" in frozen_topics:
            digests = validate_digests(frozen_topics["digests"], groups)
        elif definitions["distill"].output_schema == "episode-summary-topic-brief-v1":
            topics = []
            for index, group in enumerate(groups):
                brief = call(
                    "distill",
                    validate_summary_output,
                    artifact_label=f"distill-{index}",
                    topic_id=group["topic_id"],
                    topic_source_json=json.dumps(group, ensure_ascii=False),
                )
                topics.append({"topic_id": group["topic_id"], "summary": brief["summary"]})
            digests = {"topics": topics}
            _save(trial / "local-briefs.json", digests)
        else:
            digests = call(
                "distill",
                lambda value: validate_digests(value, groups),
                grouped_source_json=grouped_json,
            )
        composition_values = (
            {"draft_summary": case["composition_draft"]["summary"]}
            if definitions["compose"].input_schema == "episode-summary-draft-revision-v1"
            else {
                "topic_digests_json": json.dumps(
                    digests if manifest.get("composition_notes", True) else {"topics": []},
                    ensure_ascii=False,
                )
            }
        )
        if "composition_draft" in case:
            audit["draft_run_id"] = case["composition_draft"]["run_id"]
        final = call(
            "compose",
            (lambda value: assemble_digest_sentences(value, groups))
            if ordered_digest
            else validate_summary_output,
            grouped_source_json=grouped_json,
            **composition_values,
        )
        audit.update(
            status="SUCCEEDED",
            topic_count=len(groups),
            summary_characters=len(final["summary"]),
            composition_notes_supplied=(
                "topic_digests_json" in composition_values
                and manifest.get("composition_notes", True)
            ),
        )
    except Exception as exc:
        audit.update(status="FAILED", error_type=type(exc).__name__)
        raise
    finally:
        audit["published_knowledge_unchanged"] = (
            persistence.latest_ai_output(case["episode_id"], "knowledge") == before
        )
        _save(trial / "audit.json", audit)
        if not audit["published_knowledge_unchanged"]:
            raise RuntimeError("Published knowledge changed during summary experiment")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--case", required=True)
    parser.add_argument("--label", required=True)
    parser.add_argument("--allow-paid-text-generation", action="store_true")
    args = parser.parse_args()
    raise SystemExit(
        run(
            args.manifest,
            case_id=args.case,
            label=args.label,
            allow_paid=args.allow_paid_text_generation,
        )
    )
