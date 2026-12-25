from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location(
    "verify_transcript_review_batch",
    SCRIPTS / "verify_transcript_review_batch.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_verification_artifact_rebases_stale_path_to_current_data_root(
    tmp_path: Path,
) -> None:
    root = tmp_path / "data"
    transcripts = root / "transcripts"
    reviews = root / "reports" / "transcript-reviews"
    current = transcripts / "3.corrected.md"
    current.parent.mkdir(parents=True)
    current.write_text("corrected", encoding="utf-8")

    resolved = MODULE.resolve_verification_artifact(
        kind="transcript_corrected",
        episode_id=3,
        stored_path="/old-machine/podcast-news-lab/data/transcripts/3.corrected.md",
        managed_root=root,
        transcripts=transcripts,
        reviews=reviews,
    )

    assert resolved == current.resolve()


def test_verification_artifact_never_reads_existing_external_path(
    tmp_path: Path,
) -> None:
    root = tmp_path / "data"
    transcripts = root / "transcripts"
    reviews = root / "reports" / "transcript-reviews"
    current = transcripts / "3.corrected.md"
    external = tmp_path / "outside" / "3.corrected.md"
    current.parent.mkdir(parents=True)
    external.parent.mkdir(parents=True)
    current.write_text("current", encoding="utf-8")
    external.write_text("external-secret", encoding="utf-8")

    resolved = MODULE.resolve_verification_artifact(
        kind="transcript_corrected",
        episode_id=3,
        stored_path=str(external),
        managed_root=root,
        transcripts=transcripts,
        reviews=reviews,
    )

    assert resolved == current.resolve()
