"""Run an anonymous, summary-only semantic review against a captured reference."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path
from typing import Any

from podcast_news_lab.ai.provider_service import AIProviderService
from podcast_news_lab.ai.provider_store import AIProviderStore
from podcast_news_lab.ai.run_service import AIRunService
from podcast_news_lab.ai.run_store import AIRunStore
from podcast_news_lab.ai_provider import MacKeychainSecretStore
from podcast_news_lab.db import Database
from podcast_news_lab.episodes.persistence import EpisodePersistence
from podcast_news_lab.knowledge_benchmark import BenchmarkRuns, GenerationBudget

from .summary_prompt_lab import _load_manifest, _resolve_source, _sha256

PROJECT_ROOT = Path(__file__).resolve().parents[2]
LOCAL_BENCHMARK_ROOT = PROJECT_ROOT / "benchmarks/prompts/local"
DATA_ROOT = PROJECT_ROOT / "data"
REFERENCE_ROOT = LOCAL_BENCHMARK_ROOT / "reference-corpus"

REVIEW_VERSION = "summary-anonymous-review-v1-bidirectional"
STATUSES = {"direct", "merged", "partial", "missing", "contradicted"}
SIDE_ISSUE_SEVERITIES = {"major", "minor"}

SYSTEM = """你是独立的播客摘要审阅者。下面给出同一集逐字稿、若干无身份的目标信息句，以及匿名摘要 A
和 B。
你不知道哪一侧是参考摘要，也不知道另一侧来自什么模型或版本。不要猜身份，不按词面相似度、句子数或字数打分，
不要输出总分、百分比或“达到90%”之类结论。目标信息句只用于逐项核对，不代表生成阶段可以看到的资料。

对每个目标句，分别判断 A、B 是否表达了同一主要判断：
direct=主要判断和关键限定都在，merged=信息完整但并入更宽泛的一句，
partial=只覆盖部分判断或丢失关键限定，missing=没有对应信息，contradicted=与逐字稿或目标句相冲突。
每个目标句两侧都必须给出状态和简短证据。再分别审阅 A、B 的中心焦点、顺序、压缩取舍、事实限定与
来源外内容；
只记录可从逐字稿或摘要本身观察到的问题。逐字稿可能有 ASR 错误，专名冲突要标为
transcript_difference，
不要凭外部知识改正。
不要把目标句逐字复制到摘要中，也不要因为一侧更长就自动判定更好。只返回 JSON：
{
  "claim_audits":[{"claim_id":"T1","A":{"status":"direct","evidence":"..."},"B":{"status":"partial","evidence":"..."}}],
  "side_assessments":[{"side":"A","central_focus":"...","ordering":"coherent|mixed|unclear","compression":"close|overlong|too_thin|mixed","issues":[{"severity":"major|minor","dimension":"...","evidence":"..."}]}],
  "remaining_uncertainties":["..."]
}
claim_audits 必须覆盖所有目标句且每个 claim_id 只出现一次；
side_assessments 必须恰好包含 A、B 各一次。
"""


def split_summary_sentences(summary: str, language: str) -> list[str]:
    """Split a captured summary without assuming whitespace after Chinese punctuation."""

    text = str(summary).strip()
    if not text:
        return []
    if language == "en":
        rows = re.split(r"(?<=[.!?])\s+", text)
    else:
        rows = re.split(r"(?<=[。！？])", text)
    return [row.strip() for row in rows if row.strip()]


def _strip_summary_heading(text: str) -> str:
    return re.sub(r"^\s*#\s*Summary\s*", "", text, count=1, flags=re.IGNORECASE).strip()


def validate_summary_review(output: Any, claim_ids: list[str]) -> dict[str, Any]:
    """Validate the symmetric review contract before it is decoded."""

    if not isinstance(output, dict) or set(output) != {
        "claim_audits",
        "side_assessments",
        "remaining_uncertainties",
    }:
        raise ValueError(
            "Summary review must contain claim_audits, side_assessments and "
            "remaining_uncertainties only"
        )
    audits = output["claim_audits"]
    if not isinstance(audits, list) or any(not isinstance(row, dict) for row in audits):
        raise ValueError("Summary review claim_audits must be objects")
    if [row.get("claim_id") for row in audits] != claim_ids:
        raise ValueError("Summary review must cover target claims in order exactly once")
    for row in audits:
        if not isinstance(row, dict) or set(row) != {"claim_id", "A", "B"}:
            raise ValueError("Summary claim audit has an invalid shape")
        for side in ("A", "B"):
            value = row.get(side)
            if not isinstance(value, dict) or set(value) != {"status", "evidence"}:
                raise ValueError("Summary claim audit side has an invalid shape")
            if value.get("status") not in STATUSES:
                raise ValueError("Summary claim audit has an invalid status")
            if not isinstance(value.get("evidence"), str) or not value["evidence"].strip():
                raise ValueError("Summary claim audit is missing evidence")
    assessments = output["side_assessments"]
    if not isinstance(assessments, list) or any(
        not isinstance(row, dict) for row in assessments
    ):
        raise ValueError("Summary review side_assessments must be objects")
    if sorted(row.get("side") for row in assessments) != ["A", "B"]:
        raise ValueError("Summary review must assess A and B exactly once")
    for row in assessments:
        if not isinstance(row, dict) or set(row) != {
            "side",
            "central_focus",
            "ordering",
            "compression",
            "issues",
        }:
            raise ValueError("Summary side assessment has an invalid shape")
        if not isinstance(row["central_focus"], str) or not row["central_focus"].strip():
            raise ValueError("Summary side assessment is missing central_focus")
        if row["ordering"] not in {"coherent", "mixed", "unclear"}:
            raise ValueError("Summary side assessment has an invalid ordering")
        if row["compression"] not in {"close", "overlong", "too_thin", "mixed"}:
            raise ValueError("Summary side assessment has an invalid compression")
        if not isinstance(row["issues"], list):
            raise ValueError("Summary side assessment issues must be a list")
        for issue in row["issues"]:
            if not isinstance(issue, dict) or set(issue) != {"severity", "dimension", "evidence"}:
                raise ValueError("Summary side issue has an invalid shape")
            if issue["severity"] not in SIDE_ISSUE_SEVERITIES:
                raise ValueError("Summary side issue has an invalid severity")
            if not all(
                isinstance(issue[key], str) and issue[key].strip()
                for key in ("dimension", "evidence")
            ):
                raise ValueError("Summary side issue is missing evidence")
    uncertainties = output["remaining_uncertainties"]
    if not isinstance(uncertainties, list) or any(
        not isinstance(item, str) for item in uncertainties
    ):
        raise ValueError("Summary review uncertainties must be strings")
    return output


def decode_summary_review(
    output: dict[str, Any], *, candidate_side: str, claim_ids: list[str]
) -> dict[str, Any]:
    """Decode the anonymous review while preserving the side mapping."""

    reference_side = "B" if candidate_side == "A" else "A"
    by_side = {
        side: {row["claim_id"]: row[side] for row in output["claim_audits"]}
        for side in ("A", "B")
    }
    candidate_counts = {status: 0 for status in STATUSES}
    reference_counts = {status: 0 for status in STATUSES}
    claim_rows: list[dict[str, Any]] = []
    for claim_id in claim_ids:
        candidate = by_side[candidate_side][claim_id]
        reference = by_side[reference_side][claim_id]
        candidate_counts[candidate["status"]] += 1
        reference_counts[reference["status"]] += 1
        claim_rows.append(
            {
                "claim_id": claim_id,
                "candidate": candidate,
                "reference_side_observation": reference,
            }
        )
    assessments = {row["side"]: row for row in output["side_assessments"]}
    return {
        "candidate_side": candidate_side,
        "reference_side": reference_side,
        "candidate_claim_status_counts": candidate_counts,
        "reference_claim_status_counts": reference_counts,
        "claim_audits": claim_rows,
        "candidate_side_assessment": assessments[candidate_side],
        "reference_side_assessment": assessments[reference_side],
        "remaining_uncertainties": output["remaining_uncertainties"],
        "semantic_score": None,
        "target_90_proven": False,
        "not_a_human_review": True,
    }


def _load_reference_summary(reference_episode_id: str) -> tuple[Path, str]:
    records = json.loads((REFERENCE_ROOT / "manifest.json").read_text(encoding="utf-8"))
    record = next((row for row in records if str(row.get("id")) == str(reference_episode_id)), None)
    if not isinstance(record, dict) or not isinstance(record.get("folder"), str):
        raise ValueError(f"Reference episode not found: {reference_episode_id}")
    path = (REFERENCE_ROOT / record["folder"] / "03-summary.md").resolve()
    if not path.is_relative_to(REFERENCE_ROOT.resolve()) or not path.is_file():
        raise ValueError("Reference summary must be inside the managed corpus")
    return path, _strip_summary_heading(path.read_text(encoding="utf-8"))


def _successful_summaries(report: Path) -> list[dict[str, Any]]:
    rows = json.loads(report.read_text(encoding="utf-8"))
    if not isinstance(rows, list):
        raise ValueError("Generation report must be a JSON array")
    result = [
        row
        for row in rows
        if isinstance(row, dict)
        and row.get("task") == "benchmark.summary.render"
        and row.get("status") == "SUCCEEDED"
        and isinstance(row.get("output"), dict)
        and isinstance(row["output"].get("summary"), str)
    ]
    if not result:
        raise ValueError("Generation report has no successful summary render")
    return result


def _metadata(case: dict[str, Any], episode: Any) -> dict[str, Any]:
    return {
        "episode_id": int(case["episode_id"]),
        "title": str(episode["title"]),
        "podcast": str(episode["podcast_title"]),
        "duration_seconds": episode["duration_seconds"],
        "summary_mode": case.get("summary_mode"),
        "language": case.get("language", "zh"),
    }


def run(
    experiment: Path,
    *,
    case_id: str,
    label: str,
    generation_label: str,
    success_index: int | None,
    allow_paid: bool,
) -> int:
    if not allow_paid:
        raise ValueError("Explicit --allow-paid-text-generation is required")
    experiment = experiment.resolve()
    if not experiment.is_relative_to(LOCAL_BENCHMARK_ROOT) or not (
        experiment / "manifest.json"
    ).is_file():
        raise ValueError("Use a managed local summary experiment")
    if not label.replace("-", "").replace("_", "").isalnum():
        raise ValueError("Invalid summary review label")
    manifest = _load_manifest(experiment / "manifest.json")
    case = next((row for row in manifest["cases"] if str(row.get("case_id")) == str(case_id)), None)
    if not isinstance(case, dict):
        raise ValueError(f"Unknown summary case: {case_id}")
    if not generation_label.replace("-", "").replace("_", "").isalnum():
        raise ValueError("Invalid generation label")
    generation_report = experiment / f"{case_id}-{generation_label}.json"
    successful = _successful_summaries(generation_report)
    selected_index = len(successful) - 1 if success_index is None else success_index
    if not 0 <= selected_index < len(successful):
        raise ValueError("success_index is outside the successful render list")
    candidate_summary = successful[selected_index]["output"]["summary"].strip()
    reference_path, reference_summary = _load_reference_summary(str(case["reference_episode_id"]))
    language = str(case.get("language", "zh"))
    target_claims = split_summary_sentences(reference_summary, language)
    if not 3 <= len(target_claims) <= 8:
        raise ValueError("Reference summary must contain 3 to 8 target sentences")
    claim_ids = [f"T{index}" for index in range(1, len(target_claims) + 1)]
    source_path = _resolve_source(case)
    source_text = source_path.read_text(encoding="utf-8")
    candidate_side = (
        "A"
        if int(hashlib.sha256(f"{case_id}-{label}".encode()).hexdigest(), 16) % 2
        else "B"
    )
    sides = {
        candidate_side: {"summary": candidate_summary},
        ("B" if candidate_side == "A" else "A"): {"summary": reference_summary},
    }
    packet = {
        "target_claims": [
            {"id": claim_id, "text": text}
            for claim_id, text in zip(claim_ids, target_claims, strict=True)
        ],
        "source_transcript": source_text,
        "A": sides["A"],
        "B": sides["B"],
    }
    review_dir = experiment / "summary-semantic"
    review_dir.mkdir(exist_ok=True)
    stem = f"{case_id}-{label}"
    packet_path = review_dir / f"packet-{stem}.json"
    destination = review_dir / f"{stem}.json"
    decoded_path = review_dir / f"decoded-{stem}.json"
    if packet_path.exists() or destination.exists() or decoded_path.exists():
        raise ValueError(f"Summary review already exists: {stem}")
    database = Database(DATA_ROOT / "podcast-news-lab.sqlite3")
    persistence = EpisodePersistence(database, DATA_ROOT)
    episode = persistence.episode_row(int(case["episode_id"]))
    metadata = _metadata(case, episode)
    user = json.dumps({"metadata": metadata, **packet}, ensure_ascii=False)
    frozen = {
        "review_version": REVIEW_VERSION,
        "system": SYSTEM,
        "user": user,
        "candidate_side": candidate_side,
        "reference_side": "B" if candidate_side == "A" else "A",
        "generation_report_sha256": _sha256(generation_report),
        "generation_source_sha256": _sha256(source_path),
        "reference_summary_sha256": _sha256(reference_path),
        "selected_success_index": selected_index,
        "successful_render_count": len(successful),
        "reviewer_model": manifest["model"],
        "same_model_family": True,
        "not_a_human_review": True,
        "target_90_proven": False,
        "input_sha256": hashlib.sha256(f"{SYSTEM}\n\n{user}".encode()).hexdigest(),
        "reviewer_source_sha256": _sha256(Path(__file__)),
    }
    packet_path.write_text(
        json.dumps(frozen, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    before = persistence.latest_ai_output(int(case["episode_id"]), "knowledge")
    providers = AIProviderService(
        AIProviderStore(database), MacKeychainSecretStore(DATA_ROOT / "secrets/ai-provider.key")
    )
    profile = providers.public_profile(manifest["provider_id"])
    if not profile.get("enabled") or profile.get("model") != manifest["model"]:
        raise ValueError("Frozen reviewer provider changed or is disabled")
    runs = AIRunService(AIRunStore(database), providers, DATA_ROOT)
    benchmark = BenchmarkRuns(
        runs,
        destination,
        GenerationBudget(review_dir, [str(row["case_id"]) for row in manifest["cases"]], 8),
        expected_prompt_versions={"summary.semantic_review": REVIEW_VERSION},
    )
    try:
        result = benchmark(
            task="summary.semantic_review",
            episode_id=int(case["episode_id"]),
            provider_id=int(profile["id"]),
            system=SYSTEM,
            user=user,
            citations=[
                {
                    "episode_id": int(case["episode_id"]),
                    "reference_episode_id": case["reference_episode_id"],
                    "generation_report_sha256": _sha256(generation_report),
                    "reference_summary_sha256": _sha256(reference_path),
                }
            ],
            json_output=True,
            provider_json_format=True,
            prompt_version=REVIEW_VERSION,
            output_validator=lambda output: validate_summary_review(output, claim_ids),
        )
        decoded = decode_summary_review(
            result["output"], candidate_side=candidate_side, claim_ids=claim_ids
        )
        decoded.update(
            {
                "case_id": case_id,
                "reference_episode_id": case["reference_episode_id"],
                "summary_mode": case.get("summary_mode"),
                "candidate_summary": candidate_summary,
                "reference_summary": reference_summary,
                "selected_success_index": selected_index,
                "successful_render_count": len(successful),
                "review_run_id": result["run_id"],
                "review_prompt_version": REVIEW_VERSION,
                "reviewer_model": profile["model"],
                "generation_report_sha256": _sha256(generation_report),
                "reference_summary_sha256": _sha256(reference_path),
            }
        )
        decoded_path.write_text(
            json.dumps(decoded, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(
            json.dumps(
                {
                    "run_id": result["run_id"],
                    "report": str(destination),
                    "decoded": str(decoded_path),
                },
                ensure_ascii=False,
            )
        )
    finally:
        if persistence.latest_ai_output(int(case["episode_id"]), "knowledge") != before:
            raise RuntimeError("Published knowledge changed during summary semantic review")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("experiment", type=Path)
    parser.add_argument("--case", required=True)
    parser.add_argument("--label", required=True)
    parser.add_argument("--generation-label", default="r1")
    parser.add_argument("--success-index", type=int)
    parser.add_argument("--allow-paid-text-generation", action="store_true")
    args = parser.parse_args()
    return run(
        args.experiment,
        case_id=args.case,
        label=args.label,
        generation_label=args.generation_label,
        success_index=args.success_index,
        allow_paid=args.allow_paid_text_generation,
    )


if __name__ == "__main__":
    raise SystemExit(main())
