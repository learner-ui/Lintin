"""Compare local knowledge runs with the locally captured Podwise corpus.

This module is deliberately diagnostic.  It reports observable structure and
lexical alignment; it never presents those measurements as semantic accuracy
or as proof of Podwise's private generation procedure.
"""

from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import sqlite3
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any

from .annotate_reference_corpus import parse_output_items, source_terms

OUTPUT_CATEGORIES = (
    "summary",
    "takeaways",
    "outline",
    "mindmap",
    "qa",
    "keywords",
    "highlights",
)


def normalize_title(value: str) -> str:
    """Normalize harmless title decoration while retaining content words."""

    value = unicodedata.normalize("NFKC", str(value)).casefold()
    return "".join(char for char in value if char.isalnum() or "\u3400" <= char <= "\u9fff")


def title_similarity(left: str, right: str) -> float:
    """Return a bounded diagnostic similarity for two titles."""

    left_normalized, right_normalized = normalize_title(left), normalize_title(right)
    if not left_normalized or not right_normalized:
        return 0.0
    if left_normalized == right_normalized:
        return 1.0
    if left_normalized in right_normalized or right_normalized in left_normalized:
        return 0.98
    left_terms, right_terms = source_terms(left), source_terms(right)
    union = left_terms | right_terms
    lexical = len(left_terms & right_terms) / len(union) if union else 0.0
    sequence = difflib.SequenceMatcher(None, left_normalized, right_normalized).ratio()
    return round(max(lexical, sequence), 4)


def _walk_children(node: Mapping[str, Any]) -> Iterable[tuple[Mapping[str, Any], int]]:
    children = node.get("children")
    if isinstance(children, Mapping):
        children = children.get("attached", [])
    if not isinstance(children, Sequence) or isinstance(children, (str, bytes)):
        return
    for child in children:
        if isinstance(child, Mapping):
            yield child, 0
            for descendant, depth in _walk_children(child):
                yield descendant, depth + 1


def _root_children(mindmap: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    children = mindmap.get("children", [])
    if not isinstance(children, Sequence) or isinstance(children, (str, bytes)):
        return []
    return [child for child in children if isinstance(child, Mapping)]


def flatten_local_mindmap(mindmap: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Flatten chapter/topic/fact nodes in source order.

    Optional Part/group nodes are transparent.  The returned depth is the
    content depth: chapter=1, topic=2, fact=3.
    """

    result: list[dict[str, Any]] = []

    def visit(node: Mapping[str, Any], depth: int, chapter_order: int | None) -> None:
        kind = str(node.get("kind", ""))
        children = node.get("children", [])
        if not isinstance(children, Sequence) or isinstance(children, (str, bytes)):
            children = []
        if kind in {"group", "part"}:
            for child in children:
                if isinstance(child, Mapping):
                    visit(child, depth, chapter_order)
            return
        name = node.get("name", node.get("title", ""))
        if isinstance(name, str) and name.strip():
            if depth == 1:
                chapter_order = len([item for item in result if item["depth"] == 1]) + 1
            result.append(
                {
                    "depth": depth,
                    "chapter_order": chapter_order,
                    "text": name.strip(),
                    "node": node,
                }
            )
        for child in children:
            if isinstance(child, str):
                result.append(
                    {
                        "depth": depth + 1,
                        "chapter_order": chapter_order,
                        "text": child.strip(),
                        "node": child,
                    }
                )
            elif isinstance(child, Mapping):
                visit(child, depth + 1, chapter_order)

    for root in _root_children(mindmap):
        visit(root, 1, None)
    return result


def flatten_reference_mindmap(folder: Path, outline: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Read the native XMind JSON and expose the same content-depth shape."""

    sheets = json.loads((folder / "02-mindmap.json").read_text(encoding="utf-8"))
    result: list[dict[str, Any]] = []
    chapter_order = 0
    for sheet in sheets:
        root = sheet.get("rootTopic", {})
        if not isinstance(root, Mapping):
            continue
        root_children = root.get("children", {}).get("attached", [])
        if not isinstance(root_children, Sequence):
            continue
        for chapter in root_children:
            if not isinstance(chapter, Mapping):
                continue
            chapter_order += 1
            chapter_title = str(chapter.get("title", "")).strip()
            result.append(
                {
                    "depth": 1,
                    "chapter_order": chapter_order,
                    "text": chapter_title,
                    "node": chapter,
                }
            )
            topics = chapter.get("children", {}).get("attached", [])
            if not isinstance(topics, Sequence):
                continue
            for topic in topics:
                if not isinstance(topic, Mapping):
                    continue
                result.append(
                    {
                        "depth": 2,
                        "chapter_order": chapter_order,
                        "text": str(topic.get("title", "")).strip(),
                        "node": topic,
                    }
                )
                facts = topic.get("children", {}).get("attached", [])
                if not isinstance(facts, Sequence):
                    continue
                for fact in facts:
                    if isinstance(fact, Mapping):
                        text = str(fact.get("title", "")).strip()
                    else:
                        text = str(fact).strip()
                    result.append(
                        {
                            "depth": 3,
                            "chapter_order": chapter_order,
                            "text": text,
                            "node": fact,
                        }
                    )
    return result


def reference_records(reference_root: Path) -> list[dict[str, Any]]:
    """Load all complete reference episodes without reading any local DB."""

    manifest = json.loads((reference_root / "manifest.json").read_text(encoding="utf-8"))
    records = []
    for row in manifest:
        folder = reference_root / row["folder"]
        if not folder.is_dir():
            continue
        outputs = parse_output_items(folder)
        records.append(
            {
                "episode_id": str(row["id"]),
                "title": row["title"],
                "group": row.get("group"),
                "folder": row["folder"],
                "outputs": outputs,
                "mindmap_items": flatten_reference_mindmap(folder, outputs["outline"]),
            }
        )
    return records


def resolve_reference(
    local_episode_id: int | str,
    local_title: str,
    references: Sequence[Mapping[str, Any]],
    *,
    reference_episode_id: int | str | None = None,
) -> dict[str, Any]:
    """Resolve a local episode, preferring an explicit captured identity.

    Real replay manifests already contain the local-to-Podwise episode mapping.
    That mapping is stronger evidence than a title heuristic, especially when a
    local title has punctuation, language, or sponsor-prefix differences.
    """

    if reference_episode_id is not None:
        requested_id = str(reference_episode_id)
        reference = next(
            (item for item in references if str(item.get("episode_id", "")) == requested_id),
            None,
        )
        if reference is None:
            return {
                "local_episode_id": str(local_episode_id),
                "local_title": local_title,
                "status": "invalid_explicit_mapping",
                "reference_episode_id": None,
                "candidate_reference_episode_id": requested_id,
                "mapping_source": "manifest",
            }
        return {
            "local_episode_id": str(local_episode_id),
            "local_title": local_title,
            "status": "matched_explicit",
            "reference_episode_id": requested_id,
            "confidence": 1.0,
            "candidate_reference_episode_id": requested_id,
            "title_diagnostic_similarity": title_similarity(
                local_title, str(reference.get("title", ""))
            ),
            "mapping_source": "manifest",
        }

    scored = sorted(
        [
            (
                title_similarity(local_title, str(reference.get("title", ""))),
                reference,
            )
            for reference in references
        ],
        key=lambda item: item[0],
        reverse=True,
    )
    if not scored or scored[0][0] < 0.55:
        return {
            "local_episode_id": str(local_episode_id),
            "local_title": local_title,
            "status": "unmatched",
            "reference_episode_id": None,
            "confidence": scored[0][0] if scored else 0.0,
            "mapping_source": "title_similarity",
        }
    best_score, best = scored[0]
    second_score = scored[1][0] if len(scored) > 1 else 0.0
    status = "ambiguous" if best_score - second_score < 0.04 else "matched"
    return {
        "local_episode_id": str(local_episode_id),
        "local_title": local_title,
        "status": status,
        "reference_episode_id": str(best["episode_id"]) if status == "matched" else None,
        "confidence": best_score,
        "candidate_reference_episode_id": str(best["episode_id"]),
        "runner_up_confidence": second_score,
        "mapping_source": "title_similarity",
    }


def shape_from_items(items: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """Summarize chapter/topic/fact counts from a flattened mindmap."""

    chapters = [item for item in items if item.get("depth") == 1]
    topics = [item for item in items if item.get("depth") == 2]
    facts = [item for item in items if item.get("depth") == 3]
    topic_counts = []
    fact_counts = []
    for chapter in chapters:
        order = chapter.get("chapter_order")
        chapter_topics = [item for item in topics if item.get("chapter_order") == order]
        chapter_facts = [item for item in facts if item.get("chapter_order") == order]
        topic_counts.append(len(chapter_topics))
        fact_counts.append(len(chapter_facts))
    return {
        "chapter_count": len(chapters),
        "topic_count": len(topics),
        "fact_count": len(facts),
        "topic_counts": topic_counts,
        "fact_counts": fact_counts,
    }


def _field_text(item: Any, category: str) -> str:
    if isinstance(item, str):
        return item.strip()
    if not isinstance(item, Mapping):
        return ""
    if category == "outline":
        return " ".join(
            str(item.get(key, "")) for key in ("title", "text", "body", "preview") if item.get(key)
        ).strip()
    if category == "qa":
        return " ".join(
            str(item.get(key, "")) for key in ("question", "answer", "text") if item.get(key)
        ).strip()
    if category == "keywords":
        return " ".join(
            str(item.get(key, ""))
            for key in ("keyword", "term", "explanation", "text", "source_quote")
            if item.get(key)
        ).strip()
    return str(item.get("text", item.get("title", ""))).strip()


def output_field_items(output: Mapping[str, Any], category: str) -> list[dict[str, Any]]:
    """Normalize local output fields and reference-parser fields for comparison."""

    value = output.get(category, [])
    if category == "summary" and isinstance(value, str):
        value = [{"text": value}]
    if not isinstance(value, Sequence) or isinstance(value, (str, bytes)):
        return []
    return [
        {"index": index, "text": text, "raw": item}
        for index, item in enumerate(value)
        if (text := _field_text(item, category))
    ]


def text_similarity(left: str, right: str) -> float:
    """Return a bounded lexical diagnostic similarity for arbitrary output text."""

    left_normalized = unicodedata.normalize("NFKC", left).casefold()
    right_normalized = unicodedata.normalize("NFKC", right).casefold()
    if not left_normalized or not right_normalized:
        return 0.0
    if left_normalized == right_normalized:
        return 1.0
    left_terms, right_terms = source_terms(left), source_terms(right)
    union = left_terms | right_terms
    lexical = len(left_terms & right_terms) / len(union) if union else 0.0
    sequence = difflib.SequenceMatcher(None, left_normalized, right_normalized).ratio()
    return round(max(lexical, sequence), 4)


def ordered_alignment(
    reference: Sequence[Mapping[str, Any]],
    local: Sequence[Mapping[str, Any]],
    *,
    score: Any = text_similarity,
    threshold: float = 0.18,
) -> dict[str, Any]:
    """Find high-confidence monotonic pairs without hiding insertions/deletions."""

    rows, columns = len(reference), len(local)
    table = [[0.0] * (columns + 1) for _ in range(rows + 1)]
    choices: list[list[str | None]] = [[None] * (columns + 1) for _ in range(rows + 1)]
    for row in range(1, rows + 1):
        for column in range(1, columns + 1):
            candidates = [(table[row - 1][column], "skip_reference")]
            candidates.append((table[row][column - 1], "skip_local"))
            pair_score = score(reference[row - 1]["text"], local[column - 1]["text"])
            if pair_score >= threshold:
                candidates.append((table[row - 1][column - 1] + pair_score, "match"))
            table[row][column], choices[row][column] = max(candidates, key=lambda item: item[0])

    pairs: list[dict[str, Any]] = []
    row, column = rows, columns
    while row or column:
        choice = choices[row][column] if row and column else None
        if choice == "match":
            pair_score = score(reference[row - 1]["text"], local[column - 1]["text"])
            pairs.append(
                {
                    "reference_index": reference[row - 1].get("index", row - 1),
                    "local_index": local[column - 1].get("index", column - 1),
                    "similarity": pair_score,
                    "reference_text": reference[row - 1]["text"][:240],
                    "local_text": local[column - 1]["text"][:240],
                }
            )
            row -= 1
            column -= 1
        elif choice == "skip_reference":
            row -= 1
        elif choice == "skip_local":
            column -= 1
        elif row:
            row -= 1
        else:
            column -= 1
    pairs.reverse()
    matched_reference = {pair["reference_index"] for pair in pairs}
    matched_local = {pair["local_index"] for pair in pairs}
    return {
        "reference_count": rows,
        "local_count": columns,
        "matched_count": len(pairs),
        "reference_recall": round(len(matched_reference) / rows, 4) if rows else None,
        "local_precision": round(len(matched_local) / columns, 4) if columns else None,
        "mean_similarity": round(sum(pair["similarity"] for pair in pairs) / len(pairs), 4)
        if pairs
        else None,
        "pairs": pairs,
        "unmatched_reference_indices": [
            item.get("index", index)
            for index, item in enumerate(reference)
            if item.get("index", index) not in matched_reference
        ],
        "unmatched_local_indices": [
            item.get("index", index)
            for index, item in enumerate(local)
            if item.get("index", index) not in matched_local
        ],
        "lexical_only": True,
    }


def field_alignment(
    reference: Mapping[str, Any], output: Mapping[str, Any], category: str
) -> dict[str, Any]:
    ref_items = output_field_items(reference, category)
    local_items = output_field_items(output, category)
    return ordered_alignment(ref_items, local_items)


def compare_mindmap(
    reference_items: Sequence[Mapping[str, Any]], local_items: Sequence[Mapping[str, Any]]
) -> dict[str, Any]:
    """Compare chapters and topics in order, preserving chapter boundaries."""

    reference_chapters = [item for item in reference_items if item.get("depth") == 1]
    local_chapters = [item for item in local_items if item.get("depth") == 1]
    chapter_alignment = ordered_alignment(
        reference_chapters,
        local_chapters,
        score=title_similarity,
        threshold=0.2,
    )
    topic_alignments = []
    for pair in chapter_alignment["pairs"]:
        reference_order = reference_chapters[pair["reference_index"]]["chapter_order"]
        local_order = local_chapters[pair["local_index"]]["chapter_order"]
        ref_topics = [
            {"index": index, "text": item["text"]}
            for index, item in enumerate(
                item
                for item in reference_items
                if item.get("depth") == 2 and item.get("chapter_order") == reference_order
            )
        ]
        local_topics = [
            {"index": index, "text": item["text"]}
            for index, item in enumerate(
                item
                for item in local_items
                if item.get("depth") == 2 and item.get("chapter_order") == local_order
            )
        ]
        topic_alignments.append(
            {
                "reference_chapter_index": pair["reference_index"],
                "local_chapter_index": pair["local_index"],
                "alignment": ordered_alignment(
                    ref_topics,
                    local_topics,
                    score=title_similarity,
                    threshold=0.2,
                ),
            }
        )
    return {
        "reference_shape": shape_from_items(reference_items),
        "local_shape": shape_from_items(local_items),
        "chapter_alignment": chapter_alignment,
        "topic_alignments": topic_alignments,
        "lexical_only": True,
    }


def compare_record(
    reference: Mapping[str, Any],
    output: Mapping[str, Any],
) -> dict[str, Any]:
    """Build one complete, non-semantic comparison record."""

    from .structure_metrics import chapter_records, compare_structure

    local_items = flatten_local_mindmap(output.get("mindmap", {}))
    fields = {
        category: field_alignment(reference["outputs"], output, category)
        for category in OUTPUT_CATEGORIES
        if category != "mindmap"
    }
    reference_chapters = chapter_records(
        reference["mindmap_items"],
        [item.get("start_locate") for item in reference["outputs"].get("outline", [])],
    )
    local_outline = output_field_items(output, "outline")
    local_chapters = chapter_records(
        local_items,
        [item["raw"].get("start_seconds") for item in local_outline],
    )
    return {
        "reference_episode_id": reference["episode_id"],
        "reference_title": reference["title"],
        "fields": fields,
        "mindmap": compare_mindmap(reference["mindmap_items"], local_items),
        "independent_structure_metrics": compare_structure(
            reference_chapters,
            local_chapters,
        ),
        "cross_field": {
            "local_outline_mindmap_chapter_count": len(output_field_items(output, "outline"))
            == len([item for item in local_items if item.get("depth") == 1]),
            "reference_outline_mindmap_chapter_count": len(reference["outputs"]["outline"])
            == len([item for item in reference["mindmap_items"] if item.get("depth") == 1]),
        },
        "diagnostic_only": True,
    }


def _attempt_from_report(path: Path) -> tuple[dict[str, Any], int]:
    if path.is_symlink():
        raise ValueError(f"Benchmark reports cannot be symlinks: {path}")
    payload = json.loads(path.read_text(encoding="utf-8"))
    attempts = payload if isinstance(payload, list) else [payload]
    if not attempts:
        case_id, separator, _label = path.name.partition("-")
        if not separator or not case_id:
            raise ValueError(f"Invalid empty benchmark report name: {path}")
        return {
            "episode_id": case_id,
            "status": "NOT_RUN",
            "valid": False,
            "output": {},
        }, 0
    if not attempts or not all(isinstance(item, Mapping) for item in attempts):
        raise ValueError(f"Invalid benchmark report: {path}")
    # Entries are pipeline stages, not interchangeable successful candidates.
    # A successful planner must never hide a failed final expansion.
    return dict(attempts[-1]), len(attempts)


def local_episode_titles(database_path: Path) -> dict[str, str]:
    """Read only episode titles for automatic reference mapping."""

    if not database_path.is_file():
        raise FileNotFoundError(database_path)
    uri = f"file:{database_path.resolve()}?mode=ro"
    with sqlite3.connect(uri, uri=True) as connection:
        rows = connection.execute("SELECT id, title FROM episodes").fetchall()
    return {str(row[0]): str(row[1]) for row in rows}


def build_alignment_report(
    reference_root: Path,
    run_directory: Path,
    *,
    database_path: Path,
) -> dict[str, Any]:
    """Evaluate every benchmark report in a directory against captured gold."""

    references = reference_records(reference_root)
    references_by_id = {record["episode_id"]: record for record in references}
    titles = local_episode_titles(database_path)
    manifest_path = run_directory / "manifest.json"
    run_manifest = {}
    if manifest_path.is_file():
        raw_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        for case in raw_manifest.get("cases", []):
            if isinstance(case, Mapping) and case.get("episode_id") is not None:
                run_manifest[str(case["episode_id"])] = case
    trials: list[dict[str, Any]] = []
    for path in sorted(run_directory.glob("*.json")):
        if path.name in {"manifest.json", "references.json"}:
            continue
        attempt, attempt_count = _attempt_from_report(path)
        episode_id = str(attempt.get("episode_id", ""))
        local_title = titles.get(episode_id, str(attempt.get("episode_title", "")))
        case = run_manifest.get(episode_id, {})
        mapping = resolve_reference(
            episode_id,
            local_title,
            references,
            reference_episode_id=case.get("reference_episode_id"),
        )
        trial: dict[str, Any] = {
            "report_file": path.name,
            "attempt_count": attempt_count,
            "episode_id": episode_id or None,
            "prompt_version": attempt.get("prompt_version"),
            "status": attempt.get("status", "UNKNOWN"),
            "valid": attempt.get("valid"),
            "validation_error": attempt.get("validation_error"),
            "mapping": mapping,
        }
        reference = references_by_id.get(mapping.get("reference_episode_id"))
        output = attempt.get("output")
        complete = (
            attempt.get("status") == "SUCCEEDED"
            and attempt.get("valid") is True
            and isinstance(output, Mapping)
            and isinstance(output.get("mindmap"), Mapping)
        )
        trial["outcome"] = (
            "SUCCEEDED" if complete else "FAILED" if trial["status"] == "FAILED" else "INCOMPLETE"
        )
        if reference is not None and complete:
            trial["comparison"] = compare_record(reference, output)
        else:
            trial["comparison"] = None
        trials.append(trial)

    matched = [
        trial for trial in trials if trial["mapping"].get("reference_episode_id") is not None
    ]
    return {
        "schema_version": "podwise-reference-alignment-v2",
        "diagnostic_only": True,
        "reference_manifest_sha256": hashlib.sha256(
            (reference_root / "manifest.json").read_bytes()
        ).hexdigest(),
        "reference_episode_count": len(references),
        "run_file_count": len(trials),
        "matched_trial_count": len(matched),
        "unmatched_or_ambiguous_trial_count": len(trials) - len(matched),
        "comparable_trial_count": sum(trial["comparison"] is not None for trial in trials),
        "successful_trial_count": sum(trial["outcome"] == "SUCCEEDED" for trial in trials),
        "failed_trial_count": sum(trial["outcome"] == "FAILED" for trial in trials),
        "incomplete_trial_count": sum(trial["outcome"] == "INCOMPLETE" for trial in trials),
        "target_95_proven": False,
        "limitations": [
            (
                "Reference outputs are observable comparison data, not proof of private "
                "Podwise prompts."
            ),
            (
                "Lexical similarity, counts and source overlap are not semantic "
                "similarity or factual truth."
            ),
            (
                "A matched title only establishes episode identity; it does not "
                "validate generated content."
            ),
            (
                "Use repeated runs and independent semantic review before changing "
                "production defaults."
            ),
        ],
        "trials": trials,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--reference-root",
        type=Path,
        default=Path("benchmarks/prompts/local/reference-corpus"),
    )
    parser.add_argument("--run-directory", type=Path, required=True)
    parser.add_argument(
        "--database",
        type=Path,
        default=Path("data/podcast-news-lab.sqlite3"),
    )
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    project_root = Path(__file__).resolve().parents[2]
    local_root = project_root / "benchmarks/prompts/local"
    reports_root = project_root / "benchmarks/prompts/reports"
    reference_root = args.reference_root.resolve()
    run_directory = args.run_directory.resolve()
    output = args.output.resolve()
    if not reference_root.is_relative_to(local_root):
        parser.error("Reference root must be inside benchmarks/prompts/local")
    if not run_directory.is_relative_to(local_root):
        parser.error("Run directory must be inside benchmarks/prompts/local")
    if not output.is_relative_to(reports_root):
        parser.error("Output must be inside benchmarks/prompts/reports")
    report = build_alignment_report(
        reference_root,
        run_directory,
        database_path=args.database.resolve(),
    )
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(
        json.dumps(
            {
                key: report[key]
                for key in (
                    "reference_episode_count",
                    "run_file_count",
                    "matched_trial_count",
                    "unmatched_or_ambiguous_trial_count",
                    "comparable_trial_count",
                    "successful_trial_count",
                    "failed_trial_count",
                    "incomplete_trial_count",
                    "target_95_proven",
                )
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
