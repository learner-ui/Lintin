"""Build a compact structural fixture from the local reference corpus.

The fixture contains observable chapter/topic labels and counts only.  It is
not a transcript, semantic gold set, or model-training input.
"""

from __future__ import annotations

import argparse
import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from .annotate_reference_corpus import parse_output_items
from .evaluate_reference_alignment import flatten_reference_mindmap, normalize_title
from .structure_metrics import chapter_records

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ROOT = PROJECT_ROOT / "benchmarks/prompts/local/reference-corpus"
DEFAULT_CONFIG = Path(__file__).with_name("representatives.json")
DEFAULT_OUTPUT = DEFAULT_ROOT / "analysis/reference-structure-fixture.json"


def build_case_fixture(
    spec: Mapping[str, Any],
    manifest_row: Mapping[str, Any],
    outputs: Mapping[str, Any],
    mindmap_items: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Build one case without reading files or adding transcript content."""

    outline = outputs.get("outline", [])
    if not isinstance(outline, list) or not outline:
        raise ValueError("Reference outline is empty")
    starts = [item.get("start_locate") for item in outline if isinstance(item, Mapping)]
    if len(starts) != len(outline):
        raise ValueError("Reference outline contains a malformed chapter")
    chapters = chapter_records(mindmap_items, starts)
    if len(chapters) != len(outline):
        raise ValueError("Reference outline and mindmap chapter counts differ")
    for index, chapter in enumerate(chapters):
        outline_title = str(outline[index].get("title", "")).strip()
        if not outline_title or normalize_title(chapter["title"]) != normalize_title(
            outline_title
        ):
            raise ValueError("Reference outline and mindmap chapter identities differ")
        chapter["title"] = outline_title
        chapter["order"] = index + 1
    return {
        "case_id": str(spec["id"]),
        "reference_episode_id": str(manifest_row["id"]),
        "title": str(manifest_row["title"]),
        "type": str(spec["type"]),
        "role": str(spec["role"]),
        "center_question": str(spec["center_question"]),
        "boundary_rule": str(spec["boundary_rule"]),
        "reference_observation": (
            "captured observable chapter/topic structure; semantic review required"
        ),
        "chapters": chapters,
    }


def build_fixture(root: Path, config: Mapping[str, Any]) -> dict[str, Any]:
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    manifest_by_id = {str(row["id"]): row for row in manifest}
    cases = []
    for spec in config.get("episodes", []):
        case_id = str(spec["id"])
        row = manifest_by_id.get(case_id)
        if row is None:
            raise ValueError(f"Representative episode is missing from manifest: {case_id}")
        folder = root / row["folder"]
        if not folder.is_dir() or folder.is_symlink():
            raise ValueError(f"Reference folder is not a managed directory: {folder}")
        outputs = parse_output_items(folder)
        mindmap_items = flatten_reference_mindmap(folder, outputs["outline"])
        cases.append(build_case_fixture(spec, row, outputs, mindmap_items))
    if not cases:
        raise ValueError("Reference fixture requires at least one representative case")
    return {
        "schema_version": "podwise-reference-structure-fixture-v1",
        "diagnostic_only": True,
        "source": {
            "reference_corpus": root.name,
            "purpose": "independent chapter-boundary, topic-coverage, and fact-density diagnostics",
            "semantic_gold": False,
            "transcript_included": False,
        },
        "cases": cases,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    root = args.root.resolve()
    output = args.output.resolve()
    if not root.is_relative_to(PROJECT_ROOT / "benchmarks/prompts/local"):
        parser.error("Reference root must be inside benchmarks/prompts/local")
    if not output.is_relative_to(root):
        parser.error("Fixture output must be inside the reference root")
    config = json.loads(args.config.read_text(encoding="utf-8"))
    fixture = build_fixture(root, config)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(fixture, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"cases": len(fixture["cases"]), "output": str(output)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
