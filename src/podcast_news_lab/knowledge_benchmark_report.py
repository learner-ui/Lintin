"""Offline measurements of authorized knowledge trials, never a semantic score."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import statistics
from pathlib import Path
from typing import Any

from podcast_news_lab.episodes.knowledge_chapters import chapter_nodes, validate_chapter_identity


def distribution(values: list[int | float]) -> dict[str, int | float] | None:
    if not values:
        return None
    ordered = sorted(values)
    return {
        "min": ordered[0],
        "median": statistics.median(ordered),
        "p95_nearest_rank": ordered[math.ceil(len(ordered) * 0.95) - 1],
        "max": ordered[-1],
    }


def text_length(value: str) -> int:
    return len("".join(value.split()))


def tree_metrics(output: dict[str, Any]) -> dict[str, Any]:
    chapters = chapter_nodes(output["mindmap"])
    titles, topics, leaves = [], [], []
    leaf_depths, missing_topics, missing_facts, fact_counts = [], [], [], []

    def facts(node: Any, depth: int) -> None:
        if isinstance(node, str):
            leaves.append(text_length(node))
        elif node.get("children"):
            for child in node["children"]:
                facts(child, depth + 1)
            return
        else:
            leaves.append(text_length(node["name"]))
        leaf_depths.append(depth)

    for chapter_index, (_, chapter) in enumerate(chapters):
        titles.append(text_length(chapter["name"]))
        chapter_topics = chapter.get("children", [])
        if not chapter_topics:
            missing_topics.append(chapter_index)
            leaf_depths.append(1)
        chapter_fact_counts = []
        for topic_index, topic in enumerate(chapter_topics):
            topic_title = (
                topic
                if isinstance(topic, str)
                else topic.get("name", topic.get("title", ""))
                if isinstance(topic, dict)
                else ""
            )
            topics.append(text_length(topic_title))
            children = topic.get("children", []) if isinstance(topic, dict) else []
            before = len(leaves)
            if not children:
                missing_facts.append([chapter_index, topic_index])
                leaf_depths.append(2)
            for child in children:
                facts(child, 3)
            chapter_fact_counts.append(len(leaves) - before)
        fact_counts.append(chapter_fact_counts)
    try:
        validate_chapter_identity(output)
        shared_identity = True
    except (ValueError, KeyError, TypeError):
        shared_identity = False
    return {
        "chapter_count": len(chapters),
        "topic_counts": [len(node.get("children", [])) for _, node in chapters],
        "chapter_times": [node.get("timestamp") for _, node in chapters],
        "chapter_title_characters": distribution(titles),
        "topic_characters": distribution(topics),
        "fact_characters": distribution(leaves),
        "fact_count": len(leaves),
        "fact_counts_by_topic": fact_counts,
        "chapters_without_topics": missing_topics,
        "topics_without_facts": missing_facts,
        "content_leaf_depths": distribution(leaf_depths),
        "three_level_structure": bool(chapters)
        and all(titles)
        and all(topics)
        and all(leaves)
        and not missing_topics
        and not missing_facts
        and all(depth == 3 for depth in leaf_depths),
        "preview_characters": distribution(
            [text_length(item.get("preview", "")) for item in output.get("outline", [])]
        ),
        "outline_mindmap_identity": shared_identity,
        "identity_is_not_semantic_similarity": True,
    }


def repeat_stability(trials: list[dict[str, Any]]) -> dict[str, Any]:
    """Describe run-to-run count stability without treating it as semantics."""

    measured = [
        trial["measurements"]
        for trial in trials
        if trial.get("status") == "SUCCEEDED" and trial.get("measurements")
    ]
    chapter_counts = [int(item["chapter_count"]) for item in measured]
    topic_counts = [sum(int(count) for count in item["topic_counts"]) for item in measured]
    fact_counts = [int(item["fact_count"]) for item in measured]
    return {
        "run_count": len(trials),
        "successful_measured_runs": len(measured),
        "chapter_counts": chapter_counts,
        "topic_counts": topic_counts,
        "fact_counts": fact_counts,
        "chapter_count_stable": len(set(chapter_counts)) == 1 if len(measured) >= 2 else None,
        "topic_count_stable": len(set(topic_counts)) == 1 if len(measured) >= 2 else None,
        "fact_count_stable": len(set(fact_counts)) == 1 if len(measured) >= 2 else None,
        "counts_are_not_semantic_similarity": True,
    }


def stage_diagnostics(attempts: list[dict[str, Any]]) -> dict[str, Any]:
    """Separate scheduling, planning, and expansion without accepting partial output."""

    stages = {}
    for name, task in (
        ("planner", "benchmark.knowledge.plan"), ("expansion", "benchmark.knowledge")
    ):
        matching = [item for item in attempts if item.get("task") == task]
        last = matching[-1] if matching else {}
        stages[name] = {
            "status": last.get("status", "NOT_RUN"),
            "prompt_version": last.get("prompt_version"),
            "error_type": last.get("error_type"),
            "validation_error": last.get("validation_error"),
        }
        if name == "planner":
            outline = (last.get("output") or {}).get("outline")
            if isinstance(outline, list) and all(isinstance(item, dict) for item in outline):
                stages[name]["outline"] = [
                    {
                        key: chapter.get(key)
                        for key in (
                            "title", "start_seconds", "chapter_role", "boundary_basis",
                            "boundary_reason",
                        )
                    } | {"topic_count": len(chapter.get("topics", []))}
                    for chapter in outline
                ]
    final = attempts[-1] if attempts else {}
    if final.get("error_type") == "AIRunAlreadyRunning":
        outcome = "scheduling_failed"
    elif stages["expansion"]["status"] == "SUCCEEDED":
        outcome = "complete"
    elif stages["expansion"]["status"] == "FAILED":
        outcome = "expansion_failed"
    elif stages["planner"]["status"] == "FAILED":
        outcome = "planner_failed"
    else:
        outcome = "incomplete"
    return {"outcome": outcome, **stages}


def build_report(directory: Path) -> dict[str, Any]:
    manifest_bytes = (directory / "manifest.json").read_bytes()
    reference_bytes = (directory / "references.json").read_bytes()
    manifest, references = json.loads(manifest_bytes), json.loads(reference_bytes)
    reference_by_id = {item["case_id"]: item for item in references["cases"]}
    rows, calls = [], []
    for case in manifest["cases"]:
        reference = reference_by_id.get(case["case_id"])
        for path in sorted(directory.glob(f"{case['case_id']}-*.json")):
            if path.is_symlink():
                raise ValueError("Benchmark reports cannot be symlinks")
            attempts = json.loads(path.read_text(encoding="utf-8"))
            calls.extend(attempts)
            final = attempts[-1] if attempts else {}
            output = final.get("output", {})
            metrics_error = None
            try:
                measured = tree_metrics(output) if "mindmap" in output else None
            except (ValueError, KeyError, TypeError, AttributeError) as exc:
                measured = None
                metrics_error = type(exc).__name__
            rows.append(
                {
                    "report_file": path.name,
                    "case_id": case["case_id"],
                    "split": case["split"],
                    "duration_minutes": round(case["duration_seconds"] / 60, 2),
                    "prompt_version": final.get("prompt_version"),
                    "status": final.get("status", "NOT_RUN"),
                    "generation_attempts": len(attempts),
                    "stages": stage_diagnostics(attempts),
                    "measurements": measured,
                    "reference_chapter_count": len(reference["chapters"]) if reference else None,
                    "chapter_count_matches_only": (
                        measured["chapter_count"] == len(reference["chapters"])
                        if measured and reference
                        else None
                    ),
                    "semantic_score": None,
                    "validation_error": final.get("validation_error"),
                    "metrics_error": metrics_error,
                }
            )
    latencies = [item["latency_ms"] for item in calls if "latency_ms" in item]
    usage = [item["usage"] for item in calls if isinstance(item.get("usage"), dict)]
    stability_by_case = {
        case["case_id"]: repeat_stability(
            [trial for trial in rows if trial["case_id"] == case["case_id"]]
        )
        for case in manifest["cases"]
    }
    return {
        "manifest_sha256": hashlib.sha256(manifest_bytes).hexdigest(),
        "reference_sha256": hashlib.sha256(reference_bytes).hexdigest(),
        "provider_id": manifest["provider_id"],
        "model": manifest["model"],
        "generation_attempts": len(calls),
        "succeeded_attempts": sum(item.get("status") == "SUCCEEDED" for item in calls),
        "failed_attempts": sum(item.get("status") == "FAILED" for item in calls),
        "unfinished_attempts": sum(item.get("status") == "RUNNING" for item in calls),
        "trial_outcomes": {
            outcome: sum(row["stages"]["outcome"] == outcome for row in rows)
            for outcome in (
                "complete", "scheduling_failed", "planner_failed", "expansion_failed", "incomplete"
            )
        },
        "known_usage": {
            key: sum(item.get(key, 0) for item in usage)
            for key in ("prompt_tokens", "completion_tokens", "total_tokens")
        },
        "attempts_with_unknown_usage": len(calls) - len(usage),
        "measured_provider_latency_ms": distribution(latencies),
        "attempts_without_provider_latency": len(calls) - len(latencies),
        "cost": None,
        "target_95_proven": False,
        "stability_by_case": stability_by_case,
        "semantic_score": None,
        "limitations": [
            "Chapter counts/identity are descriptive metrics, not semantic or factual scores.",
            "Partial reference gold: full blinded semantic grading is outstanding.",
            "Unavailable failure usage/latency are unknown, never zero cost or zero latency.",
            "Call counts refer to audited generation attempts, not upstream billing transactions.",
            "No promotion by this report; held-out outputs cannot become tuning examples.",
        ],
        "trials": rows,
        "references": references,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2] / "benchmarks/prompts"
    directory, output = args.directory.resolve(), args.output.resolve()
    if not directory.is_relative_to(root / "local") or not output.is_relative_to(root / "reports"):
        parser.error("Use benchmarks/prompts/local inputs and benchmarks/prompts/reports output")
    report = build_report(directory)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(
        json.dumps(
            {
                key: report[key]
                for key in (
                    "generation_attempts",
                    "succeeded_attempts",
                    "failed_attempts",
                    "unfinished_attempts",
                    "known_usage",
                    "attempts_with_unknown_usage",
                    "measured_provider_latency_ms",
                    "target_95_proven",
                )
            }
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
