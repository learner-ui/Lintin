"""Republish one previous knowledge result locally, preserving both run histories."""

from __future__ import annotations

import argparse
import hashlib
import json
import uuid
from pathlib import Path

from podcast_news_lab.db import Database, now_iso


def restore_knowledge(
    database: Database,
    data_root: Path,
    *,
    episode_id: int,
    run_id: str,
    expected_current_run_id: str,
    apply: bool = False,
) -> dict:
    """Dry-run by default; append an audited local copy, never edit the old outputs."""
    root = data_root.resolve()
    if not database.path.resolve().is_relative_to(root):
        raise ValueError("Database must be inside data root")
    written: Path | None = None
    try:
        with database.transaction() as connection:
            connection.execute("BEGIN IMMEDIATE")
            previous = connection.execute(
                "SELECT * FROM ai_runs WHERE id=?", (run_id,)
            ).fetchone()
            if (
                previous is None
                or previous["episode_id"] != episode_id
                or previous["task"] not in {"knowledge", "knowledge.reduce"}
                or previous["status"] != "SUCCEEDED"
            ):
                raise ValueError("Restore source must be successful knowledge for this episode")
            current = connection.execute(
                """SELECT id FROM ai_runs WHERE episode_id=?
                   AND task IN ('knowledge','knowledge.reduce') AND status='SUCCEEDED'
                   ORDER BY started_at DESC LIMIT 1""", (episode_id,)
            ).fetchone()
            if current is None or current["id"] != expected_current_run_id:
                raise ValueError("Current knowledge changed; inspect it before restoring")
            if connection.execute(
                """SELECT 1 FROM ai_runs WHERE episode_id=? AND status='RUNNING'
                   AND (task='knowledge' OR task LIKE 'knowledge.%')""", (episode_id,)
            ).fetchone():
                raise ValueError("Knowledge generation is running")
            output = json.loads(previous["output_json"])
            if not isinstance(output, dict) or not output.get("summary"):
                raise ValueError("Restore source has no knowledge output")
            result = {
                "episode_id": episode_id,
                "restore_from_run_id": run_id,
                "replaces_run_id": expected_current_run_id,
                "prompt_version": previous["prompt_version"],
                "output_sha256": hashlib.sha256(previous["output_json"].encode()).hexdigest(),
                "provider_called": False,
                "apply": apply,
            }
            if not apply:
                return result
            restored_id = uuid.uuid4().hex
            created_at = now_iso()
            path = (
                root / "ai" / str(episode_id) / f"{restored_id}.knowledge.restore.json"
            ).resolve()
            if not path.is_relative_to(root):
                raise ValueError("Restore path must remain inside data root")
            citations = json.loads(previous["citations_json"] or "[]") + [
                {"stage": "knowledge.local_restore", **result}
            ]
            fingerprint = hashlib.sha256(json.dumps(result, sort_keys=True).encode()).hexdigest()
            payload = {
                "run_id": restored_id, "task": "knowledge", "episode_id": episode_id,
                "provider_id": previous["provider_id"], "provider": previous["provider_name"],
                "model": previous["model"], "prompt_version": previous["prompt_version"],
                "input_sha256": fingerprint, "output": output, "citations": citations,
                "usage": None, "created_at": created_at, "local_restore": result,
            }
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("x", encoding="utf-8") as handle:
                written = path
                json.dump(payload, handle, ensure_ascii=False, indent=2)
                handle.write("\n")
            connection.execute(
                """INSERT INTO ai_runs
                (id,task,episode_id,input_sha256,provider_name,provider_id,base_url,api_mode,
                 model,reasoning_effort,prompt_version,status,started_at,finished_at,
                 latency_ms,usage_json,citations_json,output_json,output_path)
                VALUES (?,'knowledge',?,?,?,?,?,?,?,?,?,'SUCCEEDED',?,?,0,'null',?,?,?)""",
                (restored_id, episode_id, fingerprint, previous["provider_name"],
                 previous["provider_id"], previous["base_url"], previous["api_mode"],
                 previous["model"], previous["reasoning_effort"], previous["prompt_version"],
                 created_at, created_at, json.dumps(citations, ensure_ascii=False),
                 previous["output_json"], str(path)),
            )
        return {**result, "run_id": restored_id, "artifact": str(path)}
    except BaseException:
        if written is not None:
            written.unlink(missing_ok=True)
        raise


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=Path("data"))
    parser.add_argument("--database", type=Path, default=Path("data/podcast-news-lab.sqlite3"))
    parser.add_argument("--episode", type=int, required=True)
    parser.add_argument("--from-run", required=True)
    parser.add_argument("--expected-current-run", required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if not args.database.is_file():
        parser.error("Database does not exist")
    print(json.dumps(restore_knowledge(
        Database(args.database), args.data_root, episode_id=args.episode,
        run_id=args.from_run, expected_current_run_id=args.expected_current_run,
        apply=args.apply,
    ), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
