from __future__ import annotations

import argparse
import json
from pathlib import Path

from podcast_news_lab.db import Database

try:
    from transcript_review_artifacts import ensure_managed_path, load_json, sha256_file
except ModuleNotFoundError:  # support imports from the repository root
    from scripts.transcript_review_artifacts import ensure_managed_path, load_json, sha256_file


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Validate and register a completed transcript review "
            "without changing raw files."
        )
    )
    parser.add_argument("--episode-id", type=int, required=True)
    parser.add_argument("--corrected", type=Path, required=True)
    parser.add_argument("--review", type=Path, required=True)
    parser.add_argument("--database", type=Path, default=Path("data/podcast-news-lab.sqlite3"))
    args = parser.parse_args()

    corrected_input = args.corrected.expanduser().resolve(strict=False)
    managed_root = corrected_input.parent.parent
    corrected = ensure_managed_path(
        corrected_input,
        managed_root,
        label="corrected transcript",
    )
    review = ensure_managed_path(args.review, managed_root, label="review")
    if not corrected.is_file() or corrected.stat().st_size == 0:
        raise SystemExit(f"Missing or empty corrected transcript: {corrected}")
    payload = load_json(review)
    if int(payload.get("episode_id", -1)) != args.episode_id:
        raise SystemExit("Review episode_id mismatch.")
    if payload.get("gate") != "PASS":
        raise SystemExit("Only a PASS review can be finalized.")
    if payload.get("raw_clean_srt_audio_modified") is not False:
        raise SystemExit("Review must explicitly confirm raw/clean/SRT/audio preservation.")

    database = Database(args.database.resolve())
    database.upsert_artifact(
        args.episode_id,
        "transcript_corrected",
        corrected,
        "succeeded",
        sha256=sha256_file(corrected),
        size_bytes=corrected.stat().st_size,
        model_or_tool_version="multi-local-decode-fidelity-review-v1",
    )
    database.upsert_artifact(
        args.episode_id,
        "transcript_review",
        review,
        "succeeded",
        sha256=sha256_file(review),
        size_bytes=review.stat().st_size,
        model_or_tool_version="review-podcast-verbatim-transcript:v1",
    )
    print(
        json.dumps(
            {
                "episode_id": args.episode_id,
                "gate": "PASS",
                "corrected": str(corrected),
                "review": str(review),
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
