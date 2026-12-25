from __future__ import annotations

import argparse
import hashlib
import json
import os
from datetime import UTC, datetime
from pathlib import Path

from podcast_news_lab.accounts.actor import actor_from_environment, set_actor
from podcast_news_lab.db import Database
from podcast_news_lab.download.integrity import probe_audio, sha256_file
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord


def local_episode_key(audio_sha256: str) -> str:
    return f"local-audio:{audio_sha256}"


def parse_published_at(value: str | None) -> datetime:
    if value is None:
        return datetime.now(UTC)
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("--published-at must include a timezone")
    return parsed


def parse_comma_list(value: str) -> list[str]:
    items: list[str] = []
    seen: set[str] = set()
    for raw in value.replace("，", ",").split(","):
        item = " ".join(raw.split()).strip()
        key = item.casefold()
        if item and key not in seen:
            items.append(item)
            seen.add(key)
    return items


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Register a local podcast audio file in place without copying, moving, "
            "renaming or modifying it."
        )
    )
    parser.add_argument("audio", type=Path)
    parser.add_argument("--title")
    parser.add_argument("--published-at")
    parser.add_argument("--description", default="")
    parser.add_argument("--keywords", default="")
    parser.add_argument("--speakers", default="")
    parser.add_argument(
        "--database",
        type=Path,
        default=Path(os.environ.get("PNLAB_DATABASE") or "data/podcast-news-lab.sqlite3"),
    )
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    set_actor(actor_from_environment())

    audio = args.audio.expanduser().resolve()
    if not audio.is_file() or audio.stat().st_size == 0:
        raise ValueError(f"audio file is missing or empty: {audio}")
    probe = probe_audio(audio)
    digest = sha256_file(audio)
    title = str(args.title or audio.stem).strip()
    if not title:
        raise ValueError("episode title is empty")
    published_at = parse_published_at(args.published_at)
    payload = {
        "audio_path": str(audio),
        "audio_sha256": digest,
        "audio_size_bytes": audio.stat().st_size,
        "duration_seconds": probe.duration_seconds,
        "episode_key": local_episode_key(digest),
        "title": title,
        "published_at": published_at.isoformat(),
        "copied": False,
        "source_modified": False,
        "dry_run": args.dry_run,
    }
    if args.dry_run:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return

    database = Database(args.database.resolve())
    database.migrate()
    podcast_id = database.upsert_podcast(
        PodcastRecord(
            title="Local podcast imports",
            author="local",
            description="Audio files registered in place for verbatim transcription.",
            feed_url="local://podcast-news-lab/imports",
            resolved_at=datetime.now(UTC),
            raw_lookup_json=None,
        )
    )
    database.initialize_podcast_state(podcast_id, following=False)
    episode = EpisodeRecord(
        guid=f"local:{digest}",
        episode_key=local_episode_key(digest),
        title=title,
        published_at=published_at,
        description=args.description,
        duration_seconds=probe.duration_seconds,
        enclosure_url=f"local:{digest}",
        enclosure_type=f"audio/{audio.suffix.lower().lstrip('.') or 'unknown'}",
        enclosure_declared_length=audio.stat().st_size,
        episode_url=None,
        explicit=None,
        rss_item_hash=hashlib.sha256(
            f"{digest}:{title}:{published_at.isoformat()}".encode()
        ).hexdigest(),
    )
    episode_id = database.upsert_episodes(podcast_id, [episode])[0]
    database.upsert_artifact(
        episode_id,
        "audio",
        audio,
        "succeeded",
        sha256=digest,
        size_bytes=audio.stat().st_size,
        model_or_tool_version="local-in-place-import-v1",
    )
    database.upsert_episode_import_metadata(
        episode_id,
        source_type="local_upload",
        source_url=str(audio),
        keywords=parse_comma_list(args.keywords),
        speakers=parse_comma_list(args.speakers),
    )
    payload["episode_id"] = episode_id
    payload["database"] = str(args.database.resolve())
    print(json.dumps(payload, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
