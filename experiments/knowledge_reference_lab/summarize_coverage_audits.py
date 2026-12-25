"""Summarize strict direct/merged/missing audits without producing a score."""

import json
from pathlib import Path


def summarize(root: Path) -> dict:
    rows = []
    for path in sorted(root.glob("*/semantic/*-v*.json")):
        if path.name.startswith("packet-"):
            continue
        try:
            attempts = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(attempts, list) or not attempts:
                continue
            result = attempts[-1]
            if not isinstance(result, dict) or result.get("status") != "SUCCEEDED":
                continue
            output = result.get("output", {})
            packet = json.loads((path.parent / f"packet-{path.name}").read_text(encoding="utf-8"))
        except (OSError, ValueError, StopIteration, json.JSONDecodeError):
            continue
        if "categories" not in output:
            continue
        candidate = packet.get("candidate_side")
        if candidate not in {"A", "B"}:
            continue
        reference = "B" if candidate == "A" else "A"
        source_packet = json.loads(packet["user"])
        for category in output["categories"]:
            audit = category.get("coverage_audit", [])
            schema = packet.get("coverage_schema")
            if schema == "bidirectional-items-v1":
                expected = {row["id"] for row in source_packet[reference][category["category"]]}
                selected = [row for row in audit if row.get("item_id") in expected]
                valid = {row.get("item_id") for row in selected} == expected
                direction = "reference_to_candidate" if valid else "incomplete_reference_audit"
            elif not audit:
                selected, valid, direction = [], False, "coverage_not_recorded"
            elif reference == "B":
                selected, valid, direction = audit, True, "legacy_reference_to_candidate"
            else:
                selected, valid, direction = [], False, "legacy_candidate_to_reference"
            rows.append(
                {
                    "review": str(path.relative_to(root)),
                    "category": category.get("category"),
                    "candidate_side": candidate,
                    "reference_side": reference,
                    "coverage_direction": direction,
                    "reference_coverage_usable": valid,
                    "reference_items": len(source_packet[reference][category["category"]]),
                    "direct": sum(item.get("status") == "direct" for item in selected)
                    if valid
                    else None,
                    "merged": sum(item.get("status") == "merged" for item in selected)
                    if valid
                    else None,
                    "missing": sum(item.get("status") == "missing" for item in selected)
                    if valid
                    else None,
                    "partial": sum(item.get("status") == "partial" for item in selected)
                    if valid
                    else None,
                    "candidate_issues": [
                        {"severity": issue.get("severity"), "dimension": issue.get("dimension")}
                        for issue in category.get("issues", [])
                        if issue.get("side") == candidate
                    ],
                }
            )
    return {
        "schema_version": "coverage-audit-summary-v2-oriented",
        "diagnostic_only": True,
        "rows": rows,
        "limitations": [
            "direct/merged/missing labels are model-assisted qualitative "
            "diagnostics, not semantic scores",
            "reviewers are same-family Gemini calls and still require human verification",
            "missing reference items may be valid editorial compression; "
            "they are not automatically factual errors",
        ],
    }


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.write_text(json.dumps(summarize(args.root), ensure_ascii=False, indent=2) + "\n")
