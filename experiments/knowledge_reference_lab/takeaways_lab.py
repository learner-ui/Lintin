"""Frozen two-stage takeaway trials using existing source and provider owners."""

from __future__ import annotations

import argparse
import hashlib
import json
from dataclasses import asdict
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
from podcast_news_lab.prompts.registry import get_prompt
from podcast_news_lab.prompts.summary_topics import SUMMARY_TOPIC_SEGMENT_V1
from podcast_news_lab.prompts.takeaways import TAKEAWAYS_LOCAL_V1, TAKEAWAYS_SELECT_V1, TAKEAWAYS_V1

ROOT = Path(__file__).resolve().parents[2]


def validate_plan(
    value: Any, groups: list[dict[str, Any]], *, inventory_only: bool = False
) -> dict[str, Any]:
    keys = {"findings"} if inventory_only else {"findings", "selected"}
    if not isinstance(value, dict) or set(value) != keys:
        raise ValueError("Expected findings and selection")
    findings = value["findings"]
    if not isinstance(findings, list) or not findings:
        raise ValueError("Empty findings")
    rows = []
    for item in findings:
        if (
            not isinstance(item, dict)
            or set(item) != {"text", "topic_ids", "role", "reason"}
            or item["role"] not in {"core", "support", "background"}
            or not isinstance(item["reason"], str)
            or not item["reason"].strip()
        ):
            raise ValueError("Invalid finding rationale")
        rows.append({"text": item["text"], "topic_ids": item["topic_ids"]})
    validate_takeaways({"takeaways": rows}, groups)
    if not inventory_only:
        select_verbatim({"selected": value["selected"]}, rows)
    return value


def save(path: Path, value: Any) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def validate_takeaways(
    value: Any,
    groups: list[dict[str, Any]],
    *,
    require_quotes: bool = False,
    require_checks: bool = False,
) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != (
        {"checks", "takeaways"} if require_checks else {"takeaways"}
    ):
        raise ValueError("Expected takeaways only")
    if require_checks and (
        not isinstance(value["checks"], list)
        or not value["checks"]
        or any(
            not isinstance(row, dict)
            or set(row) != {"draft_index", "source_fact", "issue", "decision"}
            for row in value["checks"]
        )
    ):
        raise ValueError("Missing source diagnosis")
    rows = value["takeaways"]
    if not isinstance(rows, list) or not rows:
        raise ValueError("Empty takeaways")
    known = {group["topic_id"] for group in groups}
    texts = set()
    for row in rows:
        keys = {"text", "topic_ids", "source_quotes"} if require_quotes else {"text", "topic_ids"}
        if not isinstance(row, dict) or set(row) != keys:
            raise ValueError("Invalid takeaway shape")
        if not isinstance(row["text"], str) or not row["text"].strip():
            raise ValueError("Empty takeaway text")
        ids = row["topic_ids"]
        if (
            not isinstance(ids, list)
            or not ids
            or any(not isinstance(item, str) or item not in known for item in ids)
        ):
            raise ValueError("Unknown source topic")
        if row["text"].strip() in texts:
            raise ValueError("Duplicate takeaway")
        texts.add(row["text"].strip())
        if require_quotes:
            quotes = row["source_quotes"]
            sources = [
                span["text"]
                for group in groups
                if group["topic_id"] in ids
                for span in group["source_ranges"]
            ]
            if (
                not isinstance(quotes, list)
                or not quotes
                or any(
                    not isinstance(quote, str)
                    or not quote.strip()
                    or not any(quote in source for source in sources)
                    for quote in quotes
                )
            ):
                raise ValueError("Takeaway quote is not verbatim in its source topics")
    return value


def run(
    source: Path,
    destination: Path,
    episode_id: int,
    allow_paid: bool,
    prompt_version: str = TAKEAWAYS_V1.version,
    repeats: int = 2,
    editor_version: str | None = None,
    local_selection: bool = False,
    local_version: str = TAKEAWAYS_LOCAL_V1.version,
    selection_version: str = TAKEAWAYS_SELECT_V1.version,
    local_editor_version: str | None = None,
    frozen_local: Path | None = None,
    final_editor_version: str | None = None,
    plan_version: str | None = None,
    plan_selection_version: str | None = None,
) -> None:
    if not allow_paid:
        raise ValueError("Explicit paid text authorization required")
    if repeats not in (1, 2):
        raise ValueError("Use one or two independent trials")
    source = source.resolve()
    if not (
        source.is_relative_to(ROOT / "data/transcripts")
        or (
            source.is_relative_to(ROOT / "benchmarks/prompts/local/reference-corpus")
            and source.name == "01-transcript.md"
        )
    ):
        raise ValueError("Source must be a managed transcript, never a reference answer")
    destination = destination.resolve()
    if not destination.is_relative_to(ROOT / "benchmarks/prompts/local"):
        raise ValueError("Experiment must be local")
    transcript = source.read_text(encoding="utf-8")
    database = Database(ROOT / "data/podcast-news-lab.sqlite3")
    providers = AIProviderService(
        AIProviderStore(database), MacKeychainSecretStore(ROOT / "data/secrets/ai-provider.key")
    )
    profile = providers.public_profile(7)
    if not profile.get("enabled") or profile.get("model") != "gemini-3.8-flash-high":
        raise ValueError("Authorized provider configuration changed")
    persistence = EpisodePersistence(database, ROOT / "data")
    source_meta = {"episode_id": episode_id, "title": persistence.episode_row(episode_id)["title"]}
    before = persistence.latest_ai_output(episode_id, "knowledge")
    reused = []
    if frozen_local:
        frozen_local = frozen_local.resolve()
        if (
            not frozen_local.is_relative_to(ROOT / "benchmarks/prompts/local")
            or not local_selection
        ):
            raise ValueError("Frozen local stages must be a local experiment")
        prior = json.loads((frozen_local / "manifest.json").read_text())
        if prior["source_sha256"] != hashlib.sha256(transcript.encode()).hexdigest():
            raise ValueError("Frozen local source differs")
        for repeat in range(1, repeats + 1):
            reused.append(
                {
                    "groups": json.loads((frozen_local / f"groups-r{repeat}.json").read_text()),
                    "candidates": json.loads(
                        (frozen_local / f"candidates-r{repeat}.json").read_text()
                    ),
                    "audit": json.loads(
                        (frozen_local / f"{episode_id}-r{repeat}.json").read_text()
                    ),
                }
            )
    destination.mkdir(exist_ok=False)
    (destination / "source.md").write_text(transcript, encoding="utf-8")
    definitions = {
        "takeaways.segment": SUMMARY_TOPIC_SEGMENT_V1,
        "takeaways.extract": get_prompt(TAKEAWAYS_V1.prompt_id, prompt_version),
    }
    if editor_version:
        definitions["takeaways.edit"] = get_prompt("episode.takeaways.edit", editor_version)
    if local_selection:
        if editor_version:
            raise ValueError("Choose either local selection or global editing")
        definitions = {
            "takeaways.segment": SUMMARY_TOPIC_SEGMENT_V1,
            "takeaways.local": get_prompt("episode.takeaways.local", local_version),
            "takeaways.select": get_prompt("episode.takeaways.select", selection_version),
        }
    call_limit = repeats * (32 if local_selection else len(definitions))
    if local_editor_version:
        if not local_selection:
            raise ValueError("Local editing requires local selection")
        definitions["takeaways.local_edit"] = get_prompt(
            "episode.takeaways.local_edit", local_editor_version
        )
        call_limit = repeats * 62
    if final_editor_version:
        definitions["takeaways.final_edit"] = get_prompt(
            "episode.takeaways.local_edit", final_editor_version
        )
        call_limit += repeats * 16
    if plan_version:
        if final_editor_version or editor_version:
            raise ValueError("Plan-only trial does not render or edit prose")
        definitions = {
            "takeaways.segment": SUMMARY_TOPIC_SEGMENT_V1,
            "takeaways.plan": get_prompt("episode.takeaways.plan", plan_version),
        }
        call_limit = repeats * (1 if frozen_local else 2)
        if plan_selection_version:
            definitions["takeaways.select"] = get_prompt(
                "episode.takeaways.select", plan_selection_version
            )
            call_limit += repeats
    snapshots = {}
    for path in (
        Path(__file__),
        ROOT / "src/podcast_news_lab/prompts/takeaways.py",
        ROOT / "src/podcast_news_lab/prompts/summary_topics.py",
        ROOT / "src/podcast_news_lab/episodes/summary_topics.py",
        ROOT / "src/podcast_news_lab/knowledge_benchmark.py",
        ROOT / "src/podcast_news_lab/ai/run_service.py",
    ):
        relative = path.relative_to(ROOT)
        target = destination / "snapshot" / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(path.read_bytes())
        snapshots[str(relative)] = hashlib.sha256(path.read_bytes()).hexdigest()
    save(
        destination / "manifest.json",
        {
            "episode_id": episode_id,
            "provider_id": 7,
            "model": profile["model"],
            "source_path": str(source),
            "source_metadata": source_meta,
            "source_sha256": hashlib.sha256(transcript.encode()).hexdigest(),
            "prompts": {task: asdict(prompt) for task, prompt in definitions.items()},
            "source_snapshots": snapshots,
            "repeats": repeats,
            "max_generation_calls": call_limit,
            "local_selection": local_selection,
            "reference_in_generation": False,
            "reused_model_outputs": bool(frozen_local),
            "frozen_local_directory": str(frozen_local) if frozen_local else None,
            "frozen_local_payload_sha256": hashlib.sha256(
                json.dumps(reused, ensure_ascii=False).encode()
            ).hexdigest()
            if reused
            else None,
            "cost": None,
        },
    )
    save(destination / "published-before.json", before)
    if reused:
        save(destination / "reused-local-stages.json", reused)
    catalog = source_catalog(transcript)
    save(destination / "source-catalog.json", catalog)
    budget = GenerationBudget(destination, [str(episode_id)], call_limit)
    for repeat in range(1, repeats + 1):
        benchmark = BenchmarkRuns(
            AIRunService(AIRunStore(database), providers, ROOT / "data"),
            destination / f"{episode_id}-r{repeat}.json",
            budget,
            expected_prompt_versions={task: prompt.version for task, prompt in definitions.items()},
        )
        audit: dict[str, Any] = {"cost": None, "retry_count": 0}
        groups: list[dict[str, Any]] = []
        draft: dict[str, Any] = {}
        candidates: list[dict[str, Any]] = []
        if reused:
            groups = reused[repeat - 1]["groups"]
            candidates = reused[repeat - 1]["candidates"]
            save(destination / f"groups-r{repeat}.json", groups)
            save(destination / f"candidates-r{repeat}.json", candidates)
        try:
            for task, prompt in definitions.items():
                if task.endswith("final_edit"):
                    if len(draft["takeaways"]) > 16:
                        raise ValueError("Final editing exceeds frozen call budget")
                    revised = []
                    for index, row in enumerate(draft["takeaways"]):
                        sources = [g for g in groups if g["topic_id"] in row["topic_ids"]]
                        request = prompt.render(
                            grouped_source_json=json.dumps(sources, ensure_ascii=False),
                            draft_json=json.dumps({"takeaways": [row]}, ensure_ascii=False),
                        )
                        save(
                            destination / f"request-r{repeat}-final-edit-{index}.json",
                            asdict(request),
                        )
                        result = benchmark(
                            task=task,
                            episode_id=episode_id,
                            provider_id=7,
                            system=request.system,
                            user=request.user,
                            citations=[],
                            json_output=True,
                            provider_json_format=True,
                            prompt_version=prompt.version,
                            output_validator=lambda value, sources=sources: validate_takeaways(
                                value, sources
                            ),
                        )
                        revised.extend(result["output"]["takeaways"])
                    draft = validate_takeaways({"takeaways": revised}, groups)
                    continue
                if reused and not task.endswith(("select", "plan")):
                    continue
                if task.endswith("local_edit"):
                    continue  # Executed beside its individual source topic below.
                if task.endswith("local"):
                    if len(groups) > 30:
                        raise ValueError("Local pilot exceeds frozen topic call budget")
                    for index, group in enumerate(groups):
                        request = prompt.render(
                            source_meta_json=json.dumps(source_meta, ensure_ascii=False),
                            grouped_source_json=json.dumps([group], ensure_ascii=False),
                        )
                        save(destination / f"request-r{repeat}-local-{index}.json", asdict(request))
                        result = benchmark(
                            task=task,
                            episode_id=episode_id,
                            provider_id=7,
                            system=request.system,
                            user=request.user,
                            citations=[],
                            json_output=True,
                            provider_json_format=True,
                            prompt_version=prompt.version,
                            output_validator=lambda value, group=group: validate_takeaways(
                                value, [group]
                            ),
                        )
                        if local_editor_version:
                            editor = definitions["takeaways.local_edit"]
                            edit_request = editor.render(
                                grouped_source_json=json.dumps([group], ensure_ascii=False),
                                draft_json=json.dumps(result["output"], ensure_ascii=False),
                            )
                            save(
                                destination / f"request-r{repeat}-local-edit-{index}.json",
                                asdict(edit_request),
                            )
                            result = benchmark(
                                task="takeaways.local_edit",
                                episode_id=episode_id,
                                provider_id=7,
                                system=edit_request.system,
                                user=edit_request.user,
                                citations=[],
                                json_output=True,
                                provider_json_format=True,
                                prompt_version=editor.version,
                                output_validator=lambda value, group=group: validate_takeaways(
                                    value, [group]
                                ),
                            )
                        candidates.extend(result["output"]["takeaways"])
                        print(
                            json.dumps(
                                {
                                    "repeat": repeat,
                                    "local_topic": group["topic_id"],
                                    "run_id": result["run_id"],
                                }
                            ),
                            flush=True,
                        )
                    save(destination / f"candidates-r{repeat}.json", candidates)
                    continue
                values = {"source_meta_json": json.dumps(source_meta, ensure_ascii=False)}
                values[
                    "source_catalog_json" if task.endswith("segment") else "grouped_source_json"
                ] = json.dumps(catalog if task.endswith("segment") else groups, ensure_ascii=False)
                if task.endswith("edit"):
                    values.pop("source_meta_json")
                    values["draft_json"] = json.dumps(draft, ensure_ascii=False)
                if task.endswith("select"):
                    if "{grouped_source_json}" not in prompt.user_template:
                        values.pop("grouped_source_json")
                    if "{source_meta_json}" not in prompt.user_template:
                        values.pop("source_meta_json")
                    values["candidates_json"] = json.dumps(
                        [{"index": index, **row} for index, row in enumerate(candidates)],
                        ensure_ascii=False,
                    )
                request = prompt.render(**values)
                save(destination / f"request-r{repeat}-{task}.json", asdict(request))
                result = benchmark(
                    task=task,
                    episode_id=episode_id,
                    provider_id=7,
                    system=request.system,
                    user=request.user,
                    citations=[],
                    json_output=True,
                    provider_json_format=True,
                    prompt_version=prompt.version,
                    output_validator=(lambda value: validate_partition(value, catalog))
                    if task.endswith("segment")
                    else (
                        lambda value, groups=groups, prompt=prompt: validate_plan(
                            value,
                            groups,
                            inventory_only=prompt.output_schema == "episode-takeaways-inventory-v1",
                        )
                    )
                    if task.endswith("plan")
                    else (
                        lambda value, candidates=candidates, prompt=prompt: select_verbatim(
                            value,
                            candidates,
                            question_groups=prompt.output_schema
                            == "episode-takeaways-question-selection-v1",
                        )
                    )
                    if task.endswith("select") and prompt.output_schema != "episode-takeaways-v1"
                    else (
                        lambda value, groups=groups, prompt=prompt: validate_takeaways(
                            value,
                            groups,
                            require_quotes=prompt.output_schema
                            == "episode-takeaways-evidence-prose-v1",
                            require_checks=prompt.output_schema == "episode-takeaways-revised-v1",
                        )
                    ),
                )
                if task.endswith("segment"):
                    groups = group_sources(result["output"], catalog)
                    save(destination / f"groups-r{repeat}.json", groups)
                else:
                    draft = result["output"]
                    if task.endswith("plan"):
                        save(destination / f"plan-r{repeat}.json", draft)
                        candidates = draft["findings"]
                print(
                    json.dumps({"repeat": repeat, "task": task, "run_id": result["run_id"]}),
                    flush=True,
                )
            save(destination / f"result-r{repeat}.json", draft)
            audit["status"] = "SUCCEEDED"
        except Exception as exc:
            audit.update(status="FAILED", error_type=type(exc).__name__)
            print(json.dumps(audit), flush=True)
        finally:
            after = persistence.latest_ai_output(episode_id, "knowledge")
            audit["published_unchanged"] = after == before
            save(destination / f"audit-r{repeat}.json", audit)
            save(destination / f"published-after-r{repeat}.json", after)


def select_verbatim(
    value: Any,
    candidates: list[dict[str, Any]],
    *,
    question_groups: bool = False,
) -> dict[str, Any]:
    grouping = None
    if question_groups:
        if not isinstance(value, dict) or set(value) != {"groups"}:
            raise ValueError("Expected question groups")
        grouping = value["groups"]
        if not isinstance(grouping, list) or not grouping:
            raise ValueError("Empty question groups")
        covered, selected = [], []
        for row in grouping:
            if (
                not isinstance(row, dict)
                or set(row) != {"question", "kind", "candidate_indices", "selected_indices"}
                or not isinstance(row["question"], str)
                or not row["question"].strip()
            ):
                raise ValueError("Invalid question group")
            members, choices = row["candidate_indices"], row["selected_indices"]
            if not isinstance(members, list) or not members or not isinstance(choices, list):
                raise ValueError("Invalid question membership")
            if (
                row["kind"] not in {"main", "background"}
                or any(type(index) is not int or index not in members for index in choices)
                or (row["kind"] == "main" and not choices)
                or (row["kind"] == "background" and choices)
            ):
                raise ValueError("Invalid question selection")
            covered.extend(members)
            selected.extend(choices)
        if any(type(index) is not int for index in covered) or sorted(covered) != list(
            range(len(candidates))
        ):
            raise ValueError("Question groups must partition all candidates")
        value = {"selected": selected}
    if not isinstance(value, dict) or set(value) != {"selected"}:
        raise ValueError("Expected selected indices")
    ids = value["selected"]
    if (
        not isinstance(ids, list)
        or not ids
        or any(type(index) is not int or not 0 <= index < len(candidates) for index in ids)
        or len(ids) != len(set(ids))
    ):
        raise ValueError("Invalid or duplicate selected index")
    result = {"selected": ids, "takeaways": [candidates[index] for index in ids]}
    if grouping is not None:
        result["groups"] = grouping
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    parser.add_argument("--episode-id", type=int, required=True)
    parser.add_argument("--allow-paid-text-generation", action="store_true")
    parser.add_argument("--prompt-version", default=TAKEAWAYS_V1.version)
    parser.add_argument("--repeats", type=int, choices=(1, 2), default=2)
    parser.add_argument("--editor-version")
    parser.add_argument("--local-selection", action="store_true")
    parser.add_argument("--local-version", default=TAKEAWAYS_LOCAL_V1.version)
    parser.add_argument("--selection-version", default=TAKEAWAYS_SELECT_V1.version)
    parser.add_argument("--local-editor-version")
    parser.add_argument("--frozen-local", type=Path)
    parser.add_argument("--final-editor-version")
    parser.add_argument("--plan-version")
    parser.add_argument("--plan-selection-version")
    args = parser.parse_args()
    run(
        args.source,
        args.destination,
        args.episode_id,
        args.allow_paid_text_generation,
        args.prompt_version,
        args.repeats,
        args.editor_version,
        args.local_selection,
        args.local_version,
        args.selection_version,
        args.local_editor_version,
        args.frozen_local,
        args.final_editor_version,
        args.plan_version,
        args.plan_selection_version,
    )
