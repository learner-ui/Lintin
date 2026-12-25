from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, ValidationError, model_validator

STRUCTURE_MAX_SCORE = 15.0
FACTUAL_MAX_SCORE = 30.0
DETERMINISTIC_MAX_SCORE = STRUCTURE_MAX_SCORE + FACTUAL_MAX_SCORE
_PATH_TOKEN = re.compile(r"([^.\[\]]+)|\[(\d+)\]")


class StructureRule(BaseModel):
    path: str = Field(min_length=1)
    expected_type: Literal["object", "array", "string", "number", "boolean", "null"]
    required_keys: list[str] = Field(default_factory=list)
    min_size: int | None = Field(default=None, ge=0)
    max_size: int | None = Field(default=None, ge=0)
    weight: float = Field(default=1.0, gt=0)

    @model_validator(mode="after")
    def validate_bounds(self) -> StructureRule:
        if (
            self.min_size is not None
            and self.max_size is not None
            and self.min_size > self.max_size
        ):
            raise ValueError("min_size cannot exceed max_size")
        if self.required_keys and self.expected_type != "object":
            raise ValueError("required_keys can only be used with object rules")
        return self


class FactRule(BaseModel):
    path: str = Field(default="$", min_length=1)
    values: list[str] = Field(min_length=1)
    expectation: Literal["present", "absent"] = "present"
    match: Literal["any", "all"] = "all"
    case_sensitive: bool = False
    weight: float = Field(default=1.0, gt=0)


class PromptBenchmarkCase(BaseModel):
    case_id: str = Field(pattern=r"^[a-z0-9][a-z0-9._-]*$")
    prompt_id: str = Field(min_length=1)
    prompt_version: str = Field(min_length=1)
    split: Literal["train", "dev", "test"]
    source_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    reference_output: Any
    structure_rules: list[StructureRule] = Field(min_length=1)
    fact_rules: list[FactRule] = Field(min_length=1)
    notes: list[str] = Field(default_factory=list)


class PromptBenchmarkSuite(BaseModel):
    schema_version: Literal["prompt-benchmark-suite-v1"]
    name: str = Field(min_length=1)
    cases: list[PromptBenchmarkCase] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_unique_case_ids(self) -> PromptBenchmarkSuite:
        case_ids = [case.case_id for case in self.cases]
        if len(case_ids) != len(set(case_ids)):
            raise ValueError("case_id values must be unique")
        return self


class CandidateOutput(BaseModel):
    case_id: str = Field(pattern=r"^[a-z0-9][a-z0-9._-]*$")
    output: Any


class PromptCandidateSet(BaseModel):
    schema_version: Literal["prompt-benchmark-candidates-v1"]
    outputs: list[CandidateOutput] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_unique_case_ids(self) -> PromptCandidateSet:
        case_ids = [item.case_id for item in self.outputs]
        if len(case_ids) != len(set(case_ids)):
            raise ValueError("candidate case_id values must be unique")
        return self


def _resolve_path(output: Any, path: str) -> Any:
    if path == "$":
        return output
    normalized = path[2:] if path.startswith("$.") else path
    if not normalized:
        return output
    current = output
    position = 0
    for match in _PATH_TOKEN.finditer(normalized):
        if match.start() != position and normalized[position : match.start()] != ".":
            raise KeyError(path)
        key, index = match.groups()
        if key is not None:
            if not isinstance(current, dict) or key not in current:
                raise KeyError(path)
            current = current[key]
        else:
            item_index = int(index)
            if not isinstance(current, list) or item_index >= len(current):
                raise KeyError(path)
            current = current[item_index]
        position = match.end()
    if position != len(normalized):
        raise KeyError(path)
    return current


def _json_type(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, dict):
        return "object"
    if isinstance(value, list):
        return "array"
    if isinstance(value, str):
        return "string"
    if isinstance(value, (int, float)):
        return "number"
    return "unknown"


def _value_size(value: Any) -> int | None:
    if isinstance(value, (str, list, dict)):
        return len(value)
    return None


def _normalized_text(value: Any, *, case_sensitive: bool) -> str:
    if isinstance(value, str):
        text = value
    else:
        text = json.dumps(value, ensure_ascii=False, sort_keys=True)
    text = " ".join(unicodedata.normalize("NFKC", text).split())
    return text if case_sensitive else text.casefold()


def _evaluate_structure_rule(rule: StructureRule, output: Any) -> dict[str, Any]:
    try:
        value = _resolve_path(output, rule.path)
    except KeyError:
        return {"path": rule.path, "passed": False, "reason": "path is missing"}
    actual_type = _json_type(value)
    failures: list[str] = []
    if actual_type != rule.expected_type:
        failures.append(f"expected {rule.expected_type}, got {actual_type}")
    if rule.required_keys and isinstance(value, dict):
        missing = sorted(set(rule.required_keys).difference(value))
        if missing:
            failures.append(f"missing keys: {', '.join(missing)}")
    size = _value_size(value)
    if rule.min_size is not None and (size is None or size < rule.min_size):
        failures.append(f"size is below {rule.min_size}")
    if rule.max_size is not None and (size is None or size > rule.max_size):
        failures.append(f"size exceeds {rule.max_size}")
    return {
        "path": rule.path,
        "passed": not failures,
        "reason": "; ".join(failures) if failures else None,
    }


def _evaluate_fact_rule(rule: FactRule, output: Any) -> dict[str, Any]:
    try:
        value = _resolve_path(output, rule.path)
    except KeyError:
        return {"path": rule.path, "passed": False, "reason": "path is missing"}
    haystack = _normalized_text(value, case_sensitive=rule.case_sensitive)
    needles = [
        _normalized_text(item, case_sensitive=rule.case_sensitive) for item in rule.values
    ]
    matches = [needle in haystack for needle in needles]
    if rule.expectation == "absent":
        passed = not any(matches)
    elif rule.match == "any":
        passed = any(matches)
    else:
        passed = all(matches)
    return {
        "path": rule.path,
        "passed": passed,
        "reason": None if passed else f"{rule.expectation}/{rule.match} fact rule failed",
    }


def _weighted_score(results: list[dict[str, Any]], weights: list[float], maximum: float) -> float:
    earned = sum(
        weight for result, weight in zip(results, weights, strict=True) if result["passed"]
    )
    return round(maximum * earned / sum(weights), 2)


def evaluate_prompt_case(case: PromptBenchmarkCase, output: Any) -> dict[str, Any]:
    structure = [_evaluate_structure_rule(rule, output) for rule in case.structure_rules]
    facts = [_evaluate_fact_rule(rule, output) for rule in case.fact_rules]
    structure_score = _weighted_score(
        structure,
        [rule.weight for rule in case.structure_rules],
        STRUCTURE_MAX_SCORE,
    )
    factual_score = _weighted_score(
        facts,
        [rule.weight for rule in case.fact_rules],
        FACTUAL_MAX_SCORE,
    )
    return {
        "case_id": case.case_id,
        "prompt_id": case.prompt_id,
        "prompt_version": case.prompt_version,
        "split": case.split,
        "scores": {
            "structure": structure_score,
            "factual": factual_score,
            "deterministic_total": round(structure_score + factual_score, 2),
        },
        "passed": all(result["passed"] for result in structure + facts),
        "structure_rules": structure,
        "fact_rules": facts,
    }


def run_prompt_benchmark(
    suite: PromptBenchmarkSuite,
    candidates: PromptCandidateSet,
    *,
    split: Literal["train", "dev", "test"] | None = None,
) -> dict[str, Any]:
    selected = [case for case in suite.cases if split is None or case.split == split]
    if not selected:
        raise ValueError("No benchmark cases match the selected split")
    candidate_map = {item.case_id: item.output for item in candidates.outputs}
    case_reports = []
    missing_case_ids = []
    for case in selected:
        if case.case_id not in candidate_map:
            missing_case_ids.append(case.case_id)
            case_reports.append(
                {
                    "case_id": case.case_id,
                    "prompt_id": case.prompt_id,
                    "prompt_version": case.prompt_version,
                    "split": case.split,
                    "scores": {"structure": 0.0, "factual": 0.0, "deterministic_total": 0.0},
                    "passed": False,
                    "error": "candidate output is missing",
                }
            )
            continue
        case_reports.append(evaluate_prompt_case(case, candidate_map[case.case_id]))
    averages = {
        key: round(sum(report["scores"][key] for report in case_reports) / len(case_reports), 2)
        for key in ("structure", "factual", "deterministic_total")
    }
    known_case_ids = {case.case_id for case in suite.cases}
    return {
        "schema_version": "prompt-benchmark-report-v1",
        "suite": suite.name,
        "split": split or "all",
        "case_count": len(case_reports),
        "scores": averages,
        "maximum_scores": {
            "structure": STRUCTURE_MAX_SCORE,
            "factual": FACTUAL_MAX_SCORE,
            "deterministic_total": DETERMINISTIC_MAX_SCORE,
        },
        "passed": all(report["passed"] for report in case_reports),
        "missing_case_ids": missing_case_ids,
        "unknown_candidate_case_ids": sorted(set(candidate_map).difference(known_case_ids)),
        "cases": case_reports,
    }


def _load_suite(path: Path) -> PromptBenchmarkSuite:
    return PromptBenchmarkSuite.model_validate(json.loads(path.read_text(encoding="utf-8")))


def _load_candidates(path: Path) -> PromptCandidateSet:
    return PromptCandidateSet.model_validate(json.loads(path.read_text(encoding="utf-8")))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Score local prompt outputs without making model or network calls."
    )
    parser.add_argument("suite", type=Path, help="prompt-benchmark-suite-v1 JSON file")
    parser.add_argument("candidates", type=Path, help="prompt-benchmark-candidates-v1 JSON file")
    parser.add_argument("--split", choices=("train", "dev", "test"))
    parser.add_argument("--output", type=Path, help="optional report JSON path")
    parser.add_argument(
        "--fail-under",
        type=float,
        default=0.0,
        metavar="SCORE",
        help=f"return exit code 1 below SCORE (0-{DETERMINISTIC_MAX_SCORE:g})",
    )
    args = parser.parse_args(argv)
    if not 0 <= args.fail_under <= DETERMINISTIC_MAX_SCORE:
        parser.error(f"--fail-under must be between 0 and {DETERMINISTIC_MAX_SCORE:g}")
    try:
        report = run_prompt_benchmark(
            _load_suite(args.suite),
            _load_candidates(args.candidates),
            split=args.split,
        )
    except (OSError, json.JSONDecodeError, ValidationError, ValueError) as exc:
        print(f"prompt benchmark error: {exc}", file=sys.stderr)
        return 2
    report["threshold"] = args.fail_under
    report["threshold_passed"] = (
        report["scores"]["deterministic_total"] >= args.fail_under
    )
    rendered = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered, encoding="utf-8")
    else:
        print(rendered, end="")
    return 0 if report["threshold_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
