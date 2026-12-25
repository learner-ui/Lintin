"""Build provisional source maps for four authorized reference episodes.

This tool is intentionally offline. It does not call a model or a network. The
matching output is candidate evidence for human review, not a semantic score.
"""

from __future__ import annotations

import argparse
import json
import re
import unicodedata
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2] / "benchmarks/prompts/local/reference-corpus"
CONFIG = Path(__file__).with_name("representatives.json")
TIMESTAMP_RE = re.compile(
    r"^\[\((?P<display>[^)]+)\)\]\([^)]*?locate=(?P<locate>[\d.]+)[^)]*\)\n",
    re.MULTILINE,
)
SPEAKER_RE = re.compile(r"^\*\*(?P<speaker>.+?):\*\*\s*$", re.MULTILINE)
LOCATE_RE = re.compile(r"\?locate=([\d.]+)")
HIGHLIGHT_RE = re.compile(r"^- \[\((.*?)\)\]\([^)]*\) (.+)$", re.MULTILINE)


def nfkc(text: str) -> str:
    return unicodedata.normalize("NFKC", text)


def compact(text: str) -> str:
    return re.sub(r"\s+", "", nfkc(text)).strip()


def source_terms(text: str) -> set[str]:
    """Return overlapping CJK n-grams plus normalized Latin/number terms."""

    value = nfkc(text).lower()
    terms = set(re.findall(r"[a-z][a-z0-9.-]{1,}|\d+(?:\.\d+)?", value))
    for run in re.findall(r"[\u3400-\u9fff]+", value):
        for width in (2, 3, 4):
            terms.update(run[i : i + width] for i in range(len(run) - width + 1))
    return {term for term in terms if len(term) >= 2}


def parse_segments(text: str) -> list[dict[str, Any]]:
    segments = []
    timestamps = list(TIMESTAMP_RE.finditer(text))
    for index, match in enumerate(timestamps):
        prior_speakers = list(SPEAKER_RE.finditer(text, 0, match.start()))
        speaker = prior_speakers[-1]["speaker"] if prior_speakers else "Unknown Speaker"
        end = timestamps[index + 1].start() if index + 1 < len(timestamps) else len(text)
        segments.append(
            {
                "segment_index": index,
                "speaker": speaker,
                "display_time": match["display"],
                "locate": float(match["locate"]),
                "text": text[match.end() : end].strip(),
            }
        )
    if not segments:
        raise ValueError("No transcript segments found")
    return segments


def locate_from(text: str) -> float | None:
    match = LOCATE_RE.search(text)
    return float(match[1]) if match else None


def parse_qa(text: str) -> list[dict[str, str]]:
    entries = []
    for block in re.split(r"\n\n---\n\n", text.strip()):
        question = re.search(r"\*\*Q[:：]\s*(.*?)\*\*", block, re.DOTALL)
        answer = re.search(r"\nA:\s*(.*)$", block, re.DOTALL)
        if question and answer:
            entries.append({"question": question[1].strip(), "answer": answer[1].strip()})
    return entries


def parse_output_items(folder: Path) -> dict[str, list[dict[str, Any]]]:
    outputs: dict[str, list[dict[str, Any]]] = {}
    summary = (folder / "03-summary.md").read_text(encoding="utf-8")
    outputs["summary"] = [{"kind": "summary", "text": summary.removeprefix("# Summary").strip()}]

    takeaways = (folder / "04-takeaways.md").read_text(encoding="utf-8")
    outputs["takeaways"] = [
        {"kind": "takeaway", "order": index, "text": match[1].strip()}
        for index, match in enumerate(re.finditer(r"^\* (.+)$", takeaways, re.MULTILINE), 1)
    ]

    outlines = json.loads((folder / "outline.json").read_text(encoding="utf-8"))
    outputs["outline"] = [
        {
            "kind": "chapter",
            "order": index,
            "title": item["title"],
            "text": item["body"],
            "start_locate": locate_from(item["body"]),
        }
        for index, item in enumerate(outlines, 1)
    ]

    qa = parse_qa((folder / "06-qa.md").read_text(encoding="utf-8"))
    outputs["qa"] = [
        {"kind": "qa", "order": index, "text": f"{item['question']} {item['answer']}"}
        for index, item in enumerate(qa, 1)
    ]

    keywords = []
    for line in (folder / "07-keywords.md").read_text(encoding="utf-8").splitlines():
        if line.startswith("|") and not line.startswith("|---") and "Keywords" not in line:
            fields = [field.strip() for field in line.strip("|").split("|")]
            if len(fields) == 2:
                keywords.append({"kind": "keyword", "term": fields[0], "text": " ".join(fields)})
    outputs["keywords"] = keywords

    highlights = (folder / "08-highlights.md").read_text(encoding="utf-8")
    outputs["highlights"] = [
        {"kind": "highlight", "order": index, "display_time": time, "text": text}
        for index, (time, text) in enumerate(HIGHLIGHT_RE.findall(highlights), 1)
    ]
    return outputs


def walk_topics(node: dict[str, Any], depth: int = 0):
    yield node, depth
    for child in node.get("children", {}).get("attached", []):
        yield from walk_topics(child, depth + 1)


def parse_tree_items(folder: Path, outlines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    tree = json.loads((folder / "02-mindmap.json").read_text(encoding="utf-8"))
    chapter_titles = {compact(item["title"]): index for index, item in enumerate(outlines, 1)}
    items = []
    for sheet in tree:
        for node, depth in walk_topics(sheet["rootTopic"]):
            chapter = chapter_titles.get(compact(node.get("title", "")))
            if chapter is not None:
                current_chapter = chapter
            if depth == 0 or current_chapter is None:
                continue
            items.append(
                {
                    "kind": "mindmap_node",
                    "depth": depth,
                    "chapter_order": current_chapter,
                    "text": node.get("title", "").strip(),
                }
            )
    return items


def chapter_scope(
    outlines: list[dict[str, Any]], segments: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    starts = [locate_from(item["body"]) for item in outlines]
    valid = [start for start in starts if start is not None]
    if len(valid) != len(outlines) or valid != sorted(valid):
        raise ValueError("Chapter start anchors are missing or out of order")
    result = []
    for index, start in enumerate(valid):
        end = valid[index + 1] if index + 1 < len(valid) else None
        scoped = [segment for segment in segments if segment["locate"] >= start]
        if end is not None:
            scoped = [segment for segment in scoped if segment["locate"] < end]
        result.append(
            {
                "order": index + 1,
                "start_locate": start,
                "end_locate_exclusive": end,
                "segment_indexes": [segment["segment_index"] for segment in scoped],
            }
        )
    return result


def match_candidates(text: str, segments: list[dict[str, Any]], allowed: set[int] | None = None):
    terms = source_terms(text)
    ranked = []
    for segment in segments:
        if allowed is not None and segment["segment_index"] not in allowed:
            continue
        overlap = sorted(terms & source_terms(segment["text"]), key=lambda term: (-len(term), term))
        score = sum(max(1, len(term) - 1) for term in overlap)
        if score:
            ranked.append(
                {
                    "segment_index": segment["segment_index"],
                    "locate": segment["locate"],
                    "display_time": segment["display_time"],
                    "score": score,
                    "matched_terms": overlap[:12],
                }
            )
    return sorted(ranked, key=lambda item: (-item["score"], item["locate"]))[:3]


def annotate_episode(root: Path, spec: dict[str, Any]) -> dict[str, Any]:
    manifest = {
        row["id"]: row for row in json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    }
    row = manifest[spec["id"]]
    folder = root / row["folder"]
    transcript = parse_segments((folder / "01-transcript.md").read_text(encoding="utf-8"))
    outlines = json.loads((folder / "outline.json").read_text(encoding="utf-8"))
    scopes = chapter_scope(outlines, transcript)
    scope_by_order = {scope["order"]: set(scope["segment_indexes"]) for scope in scopes}
    output_items = parse_output_items(folder)
    mindmap = parse_tree_items(folder, outlines)

    def add_matches(items: list[dict[str, Any]], chapter_key: str | None = None):
        annotated = []
        for item in items:
            chapter_order = item.get(chapter_key) if chapter_key else None
            allowed = scope_by_order.get(chapter_order) if chapter_order else None
            candidates = match_candidates(item["text"], transcript, allowed)
            annotated.append(
                {**item, "source_status": "candidate_overlap", "candidates": candidates}
            )
        return annotated

    output_items["outline"] = add_matches(output_items["outline"], "order")
    output_items["mindmap"] = add_matches(mindmap, "chapter_order")
    for key in ("summary", "takeaways", "qa", "keywords", "highlights"):
        output_items[key] = add_matches(output_items[key])

    return {
        "schema_version": "podwise-reference-source-map-v1",
        "annotation_status": "provisional_candidate_map",
        "semantic_review": (
            "required; overlap candidates are not proof of meaning or factual support"
        ),
        "episode": {
            "id": spec["id"],
            "title": row["title"],
            "folder": row["folder"],
            "url": row["url"],
        },
        "manual_annotation": {
            "type": spec["type"],
            "role": spec["role"],
            "center_question": spec["center_question"],
            "boundary_rule": spec["boundary_rule"],
            "chapters": [
                {
                    **chapter,
                    "order": index,
                    "start_locate": scopes[index - 1]["start_locate"],
                    "end_locate_exclusive": scopes[index - 1]["end_locate_exclusive"],
                    "source_status": "manual_boundary_anchor",
                }
                for index, chapter in enumerate(spec["chapters"], 1)
            ],
        },
        "transcript": {
            "segment_count": len(transcript),
            "locate_order": [segment["locate"] for segment in transcript],
            "segments": transcript,
        },
        "chapters": scopes,
        "outputs": output_items,
    }


def validate_annotation(result: dict[str, Any]) -> None:
    """Reject incomplete maps before they become research evidence."""
    manual = result["manual_annotation"]
    chapters = result["chapters"]
    if len(manual["chapters"]) != len(chapters):
        raise ValueError("Manual and parsed chapter counts differ")
    starts = [chapter["start_locate"] for chapter in chapters]
    if starts != sorted(starts) or len(starts) != len(set(starts)):
        raise ValueError("Chapter anchors are not strictly ordered")
    required = {"summary", "takeaways", "outline", "mindmap", "qa", "keywords", "highlights"}
    if set(result["outputs"]) != required:
        raise ValueError("Representative output categories are incomplete")
    if not result["transcript"]["segments"]:
        raise ValueError("Representative transcript is empty")
    for category, items in result["outputs"].items():
        if not items:
            raise ValueError(f"Representative output is empty: {category}")
        if any(item["source_status"] != "candidate_overlap" for item in items):
            raise ValueError(f"Unexpected source status in {category}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--config", type=Path, default=CONFIG)
    args = parser.parse_args()
    config = json.loads(args.config.read_text(encoding="utf-8"))
    output_dir = args.root / "analysis" / "representative-source-maps"
    output_dir.mkdir(parents=True, exist_ok=True)
    for spec in config["episodes"]:
        result = annotate_episode(args.root, spec)
        validate_annotation(result)
        target = output_dir / f"{spec['id']}.json"
        target.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(spec["id"], len(result["transcript"]["segments"]), "segments", "->", target)


if __name__ == "__main__":
    main()
