"""Export at most two explicitly selected episodes, never the personal database."""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sqlite3
from pathlib import Path

from podcast_news_lab.db import Database, now_iso

ARTIFACT_KINDS = {
    "audio",
    "transcript_raw",
    "transcript_canonical",
    "transcript_clean",
    "transcript_corrected",
    "transcript_corrected_ai",
    "transcript_srt",
}


def export_demo(source: Path, target: Path, episode_ids: list[int], published_root: Path) -> dict:
    source = source.resolve(strict=True)
    target = target.resolve()
    if not 1 <= len(set(episode_ids)) <= 2 or len(set(episode_ids)) != len(episode_ids):
        raise ValueError("Select one or two distinct approved episode IDs")
    if target.exists() or not published_root.is_absolute():
        raise ValueError("Target must not exist; published root must be absolute")
    source_root = source.parent
    manifest: dict = {"episode_ids": episode_ids, "created_at": now_iso(), "files": []}
    with sqlite3.connect(source.as_uri() + "?mode=ro", uri=True) as original:
        original.row_factory = sqlite3.Row
        original.execute("BEGIN")  # One consistent read snapshot, including committed WAL data.
        marks = ",".join("?" for _ in episode_ids)
        episodes = original.execute(
            f"SELECT * FROM episodes WHERE id IN ({marks})", episode_ids
        ).fetchall()
        if len(episodes) != len(episode_ids):
            raise ValueError("An approved episode does not exist")
        target.mkdir(mode=0o700, parents=True)
        database = Database(target / "beta.sqlite3")
        database.migrate()

        def copy_file(value: str) -> str:
            path = Path(value)
            path = (path if path.is_absolute() else source_root.parent / path).resolve(strict=True)
            if not path.is_relative_to(source_root) or not path.is_file():
                raise ValueError("Artifact escapes the managed source data root")
            relative = path.relative_to(source_root)
            destination = target / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, destination)
            destination.chmod(0o600)
            with destination.open("rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            manifest["files"].append(
                {"path": str(relative), "sha256": digest, "size": destination.stat().st_size}
            )
            return str(published_root / relative)

        def insert(connection: sqlite3.Connection, table: str, row: dict) -> None:
            columns = ",".join(row)
            values = ",".join("?" for _ in row)
            connection.execute(
                f"INSERT INTO {table} ({columns}) VALUES ({values})", tuple(row.values())
            )

        with database.transaction() as output:
            for podcast_id in {episode["podcast_id"] for episode in episodes}:
                row = original.execute(
                    "SELECT * FROM podcasts WHERE id=?", (podcast_id,)
                ).fetchone()
                insert(output, "podcasts", dict(row))
            for episode in episodes:
                insert(output, "episodes", dict(episode))
                output.execute(
                    "INSERT INTO user_episode_state"
                    "(user_id,episode_id,in_inbox,in_library,updated_at) "
                    "VALUES(1,?,1,1,?)",
                    (episode["id"], now_iso()),
                )
            for table in (
                "segments",
                "episode_insights",
                "episode_shownotes_sources",
                "transcript_chunks",
            ):
                if table == "transcript_chunks":
                    # Segment insertion triggers create raw chunks. Replace only the
                    # fresh export's generated index with the selected source layers.
                    output.execute("DELETE FROM transcript_chunks")
                for row in original.execute(
                    f"SELECT * FROM {table} WHERE episode_id IN ({marks})", episode_ids
                ):
                    insert(output, table, dict(row))
            for row in original.execute(
                f"SELECT * FROM artifacts WHERE episode_id IN ({marks})", episode_ids
            ):
                item = dict(row)
                if item["kind"] not in ARTIFACT_KINDS or item["status"] != "succeeded":
                    continue
                item["path"] = copy_file(item["path"])
                item["error_message"] = None
                insert(output, "artifacts", item)
            for episode_id in episode_ids:
                for task in ("knowledge", "transcript.cleanup"):
                    row = original.execute(
                        "SELECT * FROM ai_runs WHERE episode_id=? AND task=? "
                        "AND status='SUCCEEDED' "
                        "ORDER BY started_at DESC LIMIT 1",
                        (episode_id, task),
                    ).fetchone()
                    if row:
                        item = dict(row)
                        item.update(
                            provider_id=None,
                            retrieval_run_id=None,
                            question=None,
                            base_url="",
                            error_message=None,
                        )
                        item["output_path"] = (
                            copy_file(item["output_path"]) if item["output_path"] else None
                        )
                        insert(output, "ai_runs", item)
                # Fresh demo inbox state, never personal read/star/queue/list history.
                output.execute(
                    "INSERT INTO corpus_episode_memberships(corpus_id,episode_id,discovery_source,"
                    "processing_policy,processing_status,added_at,last_seen_at,searchable_at) "
                    "SELECT id,?,'approved-beta-demo','metadata_only','SEARCHABLE',?,?,? "
                    "FROM search_corpora WHERE slug='library'",
                    (episode_id, now_iso(), now_iso(), now_iso()),
                )
                diarization = source_root / "diarization" / f"{episode_id}.speaker-turns.json"
                if diarization.is_file():
                    copy_file(str(diarization))
            for podcast_id in {episode["podcast_id"] for episode in episodes}:
                output.execute(
                    "INSERT INTO user_podcast_state(user_id,podcast_id,following,updated_at) "
                    "VALUES(1,?,1,?)",
                    (podcast_id, now_iso()),
                )
                output.execute(
                    "INSERT INTO corpus_podcast_memberships("
                    "corpus_id,podcast_id,discovery_source,added_at,last_seen_at) "
                    "SELECT id,?,'approved-beta-demo',?,? FROM search_corpora WHERE slug='library'",
                    (podcast_id, now_iso(), now_iso()),
                )
            if output.execute("PRAGMA foreign_key_check").fetchall():
                raise ValueError("Export has invalid references")
            assert output.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        with database.connect() as output:
            output.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        (target / "beta.sqlite3").chmod(0o600)
        (target / "demo-manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2)
        )
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--published-root", type=Path, required=True)
    parser.add_argument("--episode", type=int, action="append", required=True)
    args = parser.parse_args()
    result = export_demo(args.source, args.target, args.episode, args.published_root)
    print(json.dumps({"episode_ids": result["episode_ids"], "files": len(result["files"])}))
