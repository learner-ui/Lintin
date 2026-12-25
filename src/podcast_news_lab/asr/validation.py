from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database
from podcast_news_lab.download.integrity import probe_audio, sha256_file


class SmokeValidationError(RuntimeError):
    """A recent-episode smoke test artifact failed its quality gate."""


def validate_recent_smoke(
    database: Database,
    config: AppConfig,
    limit: int = 3,
) -> Path:
    with database.connect() as connection:
        rows = connection.execute(
            """
            SELECT e.*,
                   audio.path AS audio_path,
                   audio.sha256 AS audio_sha256,
                   raw.path AS raw_path,
                   clean.path AS clean_path,
                   srt.path AS srt_path
            FROM episodes e
            JOIN artifacts audio
              ON audio.episode_id=e.id AND audio.kind='audio' AND audio.status='succeeded'
            JOIN artifacts raw
              ON raw.episode_id=e.id AND raw.kind='transcript_raw' AND raw.status='succeeded'
            JOIN artifacts clean
              ON clean.episode_id=e.id AND clean.kind='transcript_clean'
             AND clean.status='succeeded'
            JOIN artifacts srt
              ON srt.episode_id=e.id AND srt.kind='transcript_srt' AND srt.status='succeeded'
            ORDER BY e.published_at DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
    if len(rows) != limit:
        raise SmokeValidationError(f"Expected {limit} complete episodes, found {len(rows)}")

    results: list[dict[str, object]] = []
    for row in rows:
        audio_path = Path(row["audio_path"])
        raw_path = Path(row["raw_path"])
        clean_path = Path(row["clean_path"])
        srt_path = Path(row["srt_path"])
        for path in (audio_path, raw_path, clean_path, srt_path):
            if not path.exists() or path.stat().st_size <= 0:
                raise SmokeValidationError(f"Missing or empty artifact: {path}")
        probe = probe_audio(audio_path)
        actual_sha = sha256_file(audio_path)
        if actual_sha != row["audio_sha256"]:
            raise SmokeValidationError(f"Audio SHA-256 mismatch: {audio_path.name}")
        payload = json.loads(raw_path.read_text(encoding="utf-8"))
        segments = payload.get("segments") or []
        if not segments:
            raise SmokeValidationError(f"Transcript has no segments: {raw_path.name}")
        previous_end = 0.0
        character_count = 0
        for segment in segments:
            start = float(segment["start_seconds"])
            end = float(segment["end_seconds"])
            text = str(segment["text"]).strip()
            if start < 0 or end <= start or start + 0.05 < previous_end:
                raise SmokeValidationError(f"Non-monotonic timestamp: {raw_path.name}")
            if end > probe.duration_seconds + 10:
                raise SmokeValidationError(f"Timestamp exceeds audio: {raw_path.name}")
            if not text:
                raise SmokeValidationError(f"Empty transcript segment: {raw_path.name}")
            previous_end = end
            character_count += len(text)
        if not clean_path.read_text(encoding="utf-8").strip():
            raise SmokeValidationError(f"Clean transcript is empty: {clean_path.name}")
        results.append(
            {
                "episode_id": row["id"],
                "guid": row["guid"],
                "title": row["title"],
                "published_at": row["published_at"],
                "audio_bytes": probe.size_bytes,
                "audio_minutes": probe.duration_seconds / 60,
                "sha256": actual_sha,
                "segments": len(segments),
                "characters": character_count,
                "last_timestamp": previous_end,
                "timestamp_origin": payload.get("timestamp_origin"),
                "backend": payload.get("asr", {}).get("backend"),
                "model": payload.get("asr", {}).get("model"),
            }
        )

    report_path = config.storage.root / "reports" / "phase0-2-smoke-report.md"
    lines = [
        "# Phase 0–2 最近三集 Smoke Test",
        "",
        f"- 验证时间：{datetime.now(UTC).isoformat()}",
        f"- 完整集数：{len(results)}/{limit}",
        "- 验证项：音频可解码、实际大小、SHA-256、三类转录产物非空、时间戳单调、"
        "末时间不越过音频范围。",
        "",
        "| ID | 发布时间 | GUID | 音频分钟 | 字节 | Segment | 字符 | 末时间 | 时间戳来源 |",
        "|---:|---|---|---:|---:|---:|---:|---:|---|",
    ]
    for item in results:
        lines.append(
            f"| {item['episode_id']} | {item['published_at']} | {item['guid']} | "
            f"{item['audio_minutes']:.2f} | {item['audio_bytes']} | {item['segments']} | "
            f"{item['characters']} | {item['last_timestamp']:.2f}s | "
            f"{item['timestamp_origin']} |"
        )
    lines.extend(
        [
            "",
            "结论：三集全部通过自动质量门。内容准确率仍需人工金标；本报告不声明 CER、"
            "专有名词或数字准确率。",
            "",
        ]
    )
    report_path.write_text("\n".join(lines), encoding="utf-8")
    return report_path
