from __future__ import annotations

import argparse
import difflib
import json
import os
from collections import defaultdict
from datetime import UTC, datetime
from pathlib import Path

from podcast_news_lab.db import Database
from podcast_news_lab.download.integrity import sha256_file
from podcast_news_lab.transcript_corrections import load_correction_rules


def apply_replacements(text: str, replacements: dict[str, str]) -> tuple[str, dict[str, int]]:
    """Apply ordered, literal replacements and return an auditable count per rule."""
    counts: dict[str, int] = {}
    for source, target in replacements.items():
        count = text.count(source)
        if count:
            text = text.replace(source, target)
            counts[f"{source} -> {target}"] = count
    return text, counts


def _atomic_write_text(path: Path, content: str) -> None:
    """Publish one text artifact atomically, cleaning a partial write on failure."""
    path = path.expanduser().resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.part")
    try:
        with temporary.open("w", encoding="utf-8") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise


def _print_diff(path: Path, original: str, updated: str) -> None:
    diff = difflib.unified_diff(
        original.splitlines(keepends=True),
        updated.splitlines(keepends=True),
        fromfile=str(path),
        tofile=str(path),
    )
    print("".join(diff), end="")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--database", type=Path, default=Path("data/podcast-news-lab.sqlite3"))
    parser.add_argument("--transcripts", type=Path, default=Path("data/transcripts"))
    parser.add_argument(
        "--rules",
        type=Path,
        default=Path("data/corrections"),
        help="validated correction-data root containing global.json and episodes/*.json",
    )
    parser.add_argument(
        "--audit",
        type=Path,
        default=Path("data/reports/corpus-controlled-corrections.json"),
    )
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--write-audit", action="store_true")
    parser.add_argument("--diff", action="store_true", help="print a unified diff in dry-run mode")
    parser.add_argument("--episode-id", type=int)
    args = parser.parse_args()

    global_replacements, episode_replacements = load_correction_rules(args.rules)
    database = Database(args.database.expanduser().resolve())
    transcripts_root = args.transcripts.expanduser().resolve()
    audit_by_episode: dict[int, dict[str, int]] = {}
    aggregate: defaultdict[str, int] = defaultdict(int)
    changed_paths: list[tuple[int, Path, str]] = []

    for path in sorted(transcripts_root.glob("*.corrected.md")):
        if not path.stem.removesuffix(".corrected").isdigit():
            continue
        episode_id = int(path.stem.removesuffix(".corrected"))
        if episode_id < 4:
            continue
        if args.episode_id is not None and episode_id != args.episode_id:
            continue
        original = path.read_text(encoding="utf-8")
        updated, counts = apply_replacements(original, global_replacements)
        updated, episode_counts = apply_replacements(
            updated,
            episode_replacements.get(episode_id, {}),
        )
        counts.update(episode_counts)
        if updated == original:
            continue
        audit_by_episode[episode_id] = counts
        for rule, count in counts.items():
            aggregate[rule] += count
        if args.diff and not args.apply:
            _print_diff(path, original, updated)
        if args.apply:
            _atomic_write_text(path, updated)
            changed_paths.append((episode_id, path, sha256_file(path)))

    payload = {
        "mode": "apply" if args.apply else "dry-run",
        "created_at": datetime.now(UTC).isoformat(),
        "scope": "corrected transcripts only; episodes 4-101",
        "rules_schema_version": 1,
        "rules_root": str(args.rules.expanduser().resolve()),
        "raw_clean_srt_audio_modified": False,
        "changed_episode_count": len(audit_by_episode),
        "replacement_count": sum(aggregate.values()),
        "aggregate": dict(sorted(aggregate.items())),
        "episodes": {str(key): value for key, value in sorted(audit_by_episode.items())},
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))

    if args.write_audit or args.apply:
        _atomic_write_text(
            args.audit,
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        )

    if not args.apply:
        return

    for episode_id, path, digest in changed_paths:
        database.upsert_artifact(
            episode_id,
            "transcript_corrected",
            path,
            "succeeded",
            sha256=digest,
            size_bytes=path.stat().st_size,
            model_or_tool_version="controlled-corrections-v1",
        )


if __name__ == "__main__":
    main()
