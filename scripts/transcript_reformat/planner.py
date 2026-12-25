"""Read-only corrected-transcript reformat planning."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

try:
    from transcript_readability import (
        BODY_MARKER,
        gate,
        load_raw_segments,
        metrics,
        parse_transcript,
        render_body,
        slice_segments,
    )
except ModuleNotFoundError:
    from scripts.transcript_readability import (
        BODY_MARKER,
        gate,
        load_raw_segments,
        metrics,
        parse_transcript,
        render_body,
        slice_segments,
    )

from .detector import managed_path, sha256_file, snapshot_hashes
from .diffing import assert_content_sequence_preserved
from .rules import VERSION_LINE, replace_version_line


@dataclass(frozen=True)
class EpisodeReformatPaths:
    transcripts_root: Path
    reviews_root: Path
    audits_root: Path
    corrected: Path
    raw: Path
    review: Path
    audit: Path
    backup: Path
    protected: Mapping[str, Path]


@dataclass(frozen=True)
class ReformatPlan:
    episode_id: int
    paths: EpisodeReformatPaths
    before_text: str
    after_text: str
    payload: Mapping[str, Any]
    protected_hashes_before: Mapping[str, str]
    idempotent_no_change: bool = False


def episode_paths(
    episode_id: int,
    transcripts: Path,
    reviews: Path,
    audits: Path,
) -> EpisodeReformatPaths:
    transcripts_root = transcripts.expanduser().resolve()
    reviews_root = reviews.expanduser().resolve()
    audits_root = audits.expanduser().resolve()
    protected = {
        "raw": managed_path(transcripts_root, f"{episode_id}.raw.json"),
        "clean": managed_path(transcripts_root, f"{episode_id}.clean.md"),
        "srt": managed_path(transcripts_root, f"{episode_id}.srt"),
    }
    return EpisodeReformatPaths(
        transcripts_root=transcripts_root,
        reviews_root=reviews_root,
        audits_root=audits_root,
        corrected=managed_path(transcripts_root, f"{episode_id}.corrected.md"),
        raw=protected["raw"],
        review=managed_path(reviews_root, f"{episode_id}.review.json"),
        audit=managed_path(audits_root, f"{episode_id}.readability-audit.json"),
        backup=managed_path(audits_root, Path("before") / f"{episode_id}.corrected.md"),
        protected=protected,
    )


def build_reformat_plan(
    episode_id: int,
    transcripts: Path,
    reviews: Path,
    audits: Path,
    *,
    apply: bool,
    from_original_backup: bool,
) -> ReformatPlan:
    paths = episode_paths(episode_id, transcripts, reviews, audits)
    current_text = paths.corrected.read_text(encoding="utf-8")
    current_hash = sha256_file(paths.corrected)
    if not from_original_backup and VERSION_LINE in current_text and paths.audit.is_file():
        existing = json.loads(paths.audit.read_text(encoding="utf-8"))
        if (
            existing.get("gate") == "PASS"
            and existing.get("after_sha256") == current_hash
            and gate(metrics(current_text))[0] == "PASS"
        ):
            payload = dict(existing)
            payload.update(
                {
                    "mode": "no-op",
                    "idempotent_no_change": True,
                    "before_sha256": current_hash,
                    "after_sha256": current_hash,
                }
            )
            return ReformatPlan(
                episode_id=episode_id,
                paths=paths,
                before_text=current_text,
                after_text=current_text,
                payload=payload,
                protected_hashes_before={},
                idempotent_no_change=True,
            )

    source_path = (
        paths.backup if from_original_backup and paths.backup.is_file() else paths.corrected
    )
    before_text = source_path.read_text(encoding="utf-8")
    before_parsed = parse_transcript(before_text)
    before_hash = sha256_file(source_path)
    protected_hashes_before = snapshot_hashes(paths.protected)
    segments, similarity = slice_segments(before_parsed, load_raw_segments(paths.raw))
    rendered_body, headings = render_body(segments, before_parsed.explicit_headings)
    after_text = (
        f"{replace_version_line(before_parsed.prefix)}\n\n{BODY_MARKER}\n\n{rendered_body}\n"
    )
    assert_content_sequence_preserved(
        before_parsed.body,
        after_text,
        episode_id=episode_id,
    )
    after_metrics = metrics(after_text)
    gate_result, failures = gate(after_metrics)
    if gate_result != "PASS":
        raise ValueError(f"episode {episode_id}: readability gate failed: {failures}")

    payload = {
        "episode_id": episode_id,
        "created_at": datetime.now(UTC).isoformat(),
        "mode": "apply" if apply else "dry-run",
        "gate": gate_result,
        "source_standard": [
            str(managed_path(paths.transcripts_root, "1.corrected.md")),
            str(managed_path(paths.transcripts_root, "4.corrected.md")),
        ],
        "raw_clean_srt_audio_modified": False,
        "paid_api_used": False,
        "content_sequence_preserved": True,
        "raw_corrected_alignment_ratio": round(similarity, 6),
        "before_sha256": before_hash,
        "after_sha256": hashlib.sha256(after_text.encode("utf-8")).hexdigest(),
        "headings": headings,
        "metrics": after_metrics,
        "failures": failures,
        "protected_hashes_before": protected_hashes_before,
    }
    return ReformatPlan(
        episode_id=episode_id,
        paths=paths,
        before_text=before_text,
        after_text=after_text,
        payload=payload,
        protected_hashes_before=protected_hashes_before,
    )
