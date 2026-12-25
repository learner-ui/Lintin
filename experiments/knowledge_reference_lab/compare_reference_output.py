"""Compare existing local knowledge output with an authorized reference map.

The report is deliberately diagnostic: lexical overlap and node counts are not
semantic similarity, factual fidelity, or a 95% score.
"""

from __future__ import annotations

import argparse
import difflib
import json
import re
import unicodedata
from pathlib import Path
from typing import Any

try:
    from .annotate_reference_corpus import source_terms
except ImportError:
    from annotate_reference_corpus import source_terms


def normalize(text: str) -> str:
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text)).lower()


def title_similarity(left: str, right: str) -> float:
    left_terms = source_terms(left)
    right_terms = source_terms(right)
    union = left_terms | right_terms
    lexical = len(left_terms & right_terms) / len(union) if union else 0.0
    sequence = difflib.SequenceMatcher(None, normalize(left), normalize(right)).ratio()
    return round(max(lexical, sequence), 4)


def reference_chapters(reference: dict[str, Any]) -> list[dict[str, Any]]:
    nodes = reference["outputs"]["mindmap"]
    grouped: dict[int, dict[str, Any]] = {}
    for node in nodes:
        if node["depth"] == 1:
            grouped[node["chapter_order"]] = {"title": node["text"], "topics": []}
        elif node["depth"] == 2:
            grouped.setdefault(node["chapter_order"], {"title": "", "topics": []})["topics"].append(
                {"title": node["text"], "leaves": 0}
            )
        elif node["depth"] == 3:
            topics = grouped[node["chapter_order"]]["topics"]
            if topics:
                topics[-1]["leaves"] += 1
    return [grouped[index] for index in sorted(grouped)]


def local_chapters(attempt: dict[str, Any]) -> list[dict[str, Any]]:
    mindmap = attempt["output"]["mindmap"]
    result = []
    for chapter in mindmap.get("children", []):
        topics = chapter.get("children", [])
        result.append(
            {
                "title": chapter.get("name", ""),
                "topics": [
                    {"title": topic.get("name", ""), "leaves": len(topic.get("children", []))}
                    for topic in topics
                ],
            }
        )
    return result


def align_chapters_by_position(
    reference: list[dict[str, Any]], local: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Align chapters by source order; order is part of the reference contract."""
    aligned = []
    for index in range(max(len(reference), len(local))):
        ref_chapter = reference[index] if index < len(reference) else None
        local_chapter = local[index] if index < len(local) else None
        aligned.append(
            {
                "reference_order": index + 1 if ref_chapter else None,
                "local_order": index + 1 if local_chapter else None,
                "title_similarity": (
                    title_similarity(ref_chapter["title"], local_chapter["title"])
                    if ref_chapter and local_chapter
                    else 0.0
                ),
                "reference": ref_chapter,
                "local": local_chapter,
            }
        )
    return aligned


def compare(reference: dict[str, Any], attempt: dict[str, Any]) -> dict[str, Any]:
    ref_chapters = reference_chapters(reference)
    local = local_chapters(attempt)
    aligned = align_chapters_by_position(ref_chapters, local)
    for row in aligned:
        ref_topics = row["reference"]["topics"] if row["reference"] else []
        local_topics = row["local"]["topics"] if row["local"] else []
        topic_pairs = []
        for ref_topic in ref_topics:
            if local_topics:
                best = max(
                    (
                        (title_similarity(ref_topic["title"], local_topic["title"]), local_topic)
                        for local_topic in local_topics
                    ),
                    key=lambda pair: pair[0],
                )
                topic_pairs.append(
                    {
                        "reference_title": ref_topic["title"],
                        "best_local_title": best[1]["title"],
                        "title_similarity": best[0],
                        "reference_leaves": ref_topic["leaves"],
                        "best_local_leaves": best[1]["leaves"],
                    }
                )
            else:
                topic_pairs.append(
                    {
                        "reference_title": ref_topic["title"],
                        "best_local_title": None,
                        "title_similarity": 0.0,
                        "reference_leaves": ref_topic["leaves"],
                        "best_local_leaves": 0,
                    }
                )
        row["topic_pairs"] = topic_pairs
        row["reference_topic_count"] = len(ref_topics)
        row["local_topic_count"] = len(local_topics)
        row["reference_leaf_count"] = sum(topic["leaves"] for topic in ref_topics)
        row["local_leaf_count"] = sum(topic["leaves"] for topic in local_topics)
    return {
        "schema_version": "podwise-reference-output-diagnostic-v1",
        "diagnostic_only": True,
        "limitations": [
            "Title overlap and counts are not semantic similarity or factual fidelity.",
            "Chapters are aligned by audio order; a missing or extra chapter shifts later pairs.",
            "This report does not score summary, takeaways, QA, keywords, or highlights.",
        ],
        "local": {
            "episode_id": attempt["episode_id"],
            "prompt_version": attempt["prompt_version"],
            "run_id": attempt.get("run_id"),
        },
        "reference": {
            "episode_id": reference["episode"]["id"],
            "title": reference["episode"]["title"],
        },
        "reference_chapter_count": len(ref_chapters),
        "local_chapter_count": len(local),
        "aligned_chapters": aligned,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("run", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    reference = json.loads(args.reference.read_text(encoding="utf-8"))
    attempts = json.loads(args.run.read_text(encoding="utf-8"))
    attempt = next((item for item in reversed(attempts) if item.get("valid")), attempts[-1])
    result = compare(reference, attempt)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(
        result["local"]["episode_id"],
        result["reference_chapter_count"],
        "reference chapters vs",
        result["local_chapter_count"],
        "local chapters ->",
        args.output,
    )


if __name__ == "__main__":
    main()
