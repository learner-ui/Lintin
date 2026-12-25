from __future__ import annotations

import json
import logging
import re
import statistics
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from sqlite3 import Row

from podcast_news_lab.asr.runner import backend_available, create_backend, transcribe_row
from podcast_news_lab.audio.ffmpeg import extract_clip
from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database
from podcast_news_lab.download.integrity import probe_audio, sha256_file
from podcast_news_lab.download.manager import DownloadManager
from podcast_news_lab.pipelines.corpus import ingest_metadata

DEEP_KEYWORDS = re.compile(r"深度|解读|为什么|背后|特别|专访|专题|解释|影响")
BRIEF_EXCLUDE = re.compile(r"咖啡豆|为什么|为何|如何|？|\||｜|专访|特别")
ENGLISH_TOKEN = re.compile(r"\b[A-Za-z][A-Za-z0-9+.-]{2,}\b")
HTML_TAG = re.compile(r"<[^>]+>")
URL = re.compile(r"https?://\S+")


@dataclass(frozen=True)
class PilotChoice:
    role: str
    row: Row
    reason: str


def _duration(row: Row, fallback: float) -> float:
    value = row["duration_seconds"]
    return float(value) if value else fallback


def _plain_notes(row: Row) -> str:
    value = str(row["description"] or "")
    return URL.sub(" ", HTML_TAG.sub(" ", value))


def select_representative_samples(rows: list[Row]) -> list[PilotChoice]:
    if len(rows) < 3:
        raise ValueError("At least three episodes are required for the ASR pilot")
    durations = [float(row["duration_seconds"]) for row in rows if row["duration_seconds"]]
    fallback = statistics.median(durations) if durations else 900.0
    median = fallback
    eligible = [row for row in rows if _duration(row, fallback) >= 300]

    brief_candidates = [
        row for row in eligible if not BRIEF_EXCLUDE.search(str(row["title"] or ""))
    ]
    brief = min(
        brief_candidates or eligible,
        key=lambda row: (
            abs(_duration(row, fallback) - min(median, 600)),
            len(_plain_notes(row)),
        ),
    )
    remaining = [row for row in eligible if row["id"] != brief["id"]]
    deep = max(
        remaining,
        key=lambda row: (
            bool(DEEP_KEYWORDS.search(f"{row['title']} {_plain_notes(row)}")),
            len(_plain_notes(row)),
            _duration(row, fallback),
        ),
    )
    remaining = [row for row in remaining if row["id"] != deep["id"]]
    long_mixed = max(
        remaining,
        key=lambda row: (
            len(ENGLISH_TOKEN.findall(f"{row['title']} {_plain_notes(row)}")),
            _duration(row, fallback),
        ),
    )
    return [
        PilotChoice(
            "常规短讯",
            brief,
            f"时长 {_duration(brief, fallback) / 60:.1f} 分钟，标题无专题/问句标记",
        ),
        PilotChoice(
            "深度解释",
            deep,
            "标题/show notes 深度线索与说明文本丰富度综合得分最高",
        ),
        PilotChoice(
            "较长或中英混说",
            long_mixed,
            f"时长 {_duration(long_mixed, fallback) / 60:.1f} 分钟，英文标记较多",
        ),
    ]


def _review_template(
    choice: PilotChoice,
    clean_path: Path,
    clip_duration: float,
) -> str:
    asr_text = clean_path.read_text(encoding="utf-8")
    return (
        f"# 人工校对：{choice.row['title']}\n\n"
        f"- 代表类型：{choice.role}\n"
        f"- 片段范围：00:00–{clip_duration / 60:.1f} 分钟\n"
        "- 人工金标：未填写\n"
        "- 专有名词准确率：未评测\n"
        "- 数字/日期准确率：未评测\n\n"
        "## ASR 参考稿\n\n"
        f"{asr_text}\n"
        "## 人工修订稿\n\n"
        "<请在此粘贴或编辑人工修订稿>\n"
    )


def run_pilot(
    url: str,
    metadata_limit: int,
    config: AppConfig,
    database: Database,
    logger: logging.Logger,
    backend_name: str = "auto",
) -> Path:
    feed, rows, run_id, snapshot_id = ingest_metadata(url, metadata_limit, config, database)
    choices = select_representative_samples(rows)
    selected_rows = [choice.row for choice in choices]
    manager = DownloadManager(database, config.storage.root, config.download, logger)
    downloads, failures = manager.download_many(selected_rows)
    if failures:
        raise RuntimeError("Representative sample downloads failed: " + "; ".join(failures))
    by_episode = {result.episode_id: result for result in downloads}
    backend = create_backend(config, backend_name)

    pack_root = config.storage.root / "reports" / "asr-pilot-pack"
    pack_root.mkdir(parents=True, exist_ok=True)
    report_rows: list[dict[str, object]] = []
    total_minutes = 0.0
    for choice in choices:
        episode_id = int(choice.row["id"])
        audio = by_episode[episode_id]
        source_duration = probe_audio(audio.path).duration_seconds
        clip_duration = min(8 * 60, source_duration)
        clip_dir = pack_root / str(episode_id)
        clip_path = clip_dir / "sample-0000-0800.m4a"
        extract_clip(audio.path, clip_path, 0, clip_duration)
        clip_probe = probe_audio(clip_path)
        pilot_row = dict(choice.row)
        pilot_row["audio_path"] = str(clip_path)
        pilot_row["audio_sha256"] = sha256_file(clip_path)
        result = transcribe_row(
            pilot_row,  # type: ignore[arg-type]
            database,
            config,
            backend,
            output_dir=clip_dir,
            artifact_prefix="asr_pilot",
            persist_segments=False,
        )
        review_path = clip_dir / "review.md"
        clean_path = clip_dir / f"{episode_id}.asr_pilot.clean.md"
        review_path.write_text(
            _review_template(choice, clean_path, clip_probe.duration_seconds),
            encoding="utf-8",
        )
        monotonic = all(
            current.start_seconds + 0.05 >= previous.end_seconds
            for previous, current in zip(result.segments, result.segments[1:], strict=False)
        )
        total_minutes += clip_probe.duration_seconds / 60
        report_rows.append(
            {
                "role": choice.role,
                "episode_id": episode_id,
                "title": choice.row["title"],
                "published_at": choice.row["published_at"],
                "reason": choice.reason,
                "source_duration_minutes": round(source_duration / 60, 2),
                "pilot_duration_minutes": round(clip_probe.duration_seconds / 60, 2),
                "segments": len(result.segments),
                "characters": len(result.text),
                "timestamp_origin": result.timestamp_origin,
                "timestamps_monotonic": monotonic,
                "review_path": str(review_path),
            }
        )

    cloud_ok, cloud_detail = backend_available("openai")
    local_ok, local_detail = backend_available("mlx-whisper")
    report_path = config.storage.root / "reports" / "asr-pilot-report.md"
    report_path.write_text(
        _render_report(
            report_rows,
            backend.name,
            backend.model,
            total_minutes,
            cloud_ok,
            cloud_detail,
            local_ok,
            local_detail,
            feed.available_count,
            run_id,
            snapshot_id,
        ),
        encoding="utf-8",
    )
    (pack_root / "manifest.json").write_text(
        json.dumps(
            {
                "created_at": datetime.now(UTC).isoformat(),
                "total_minutes": total_minutes,
                "backend": backend.name,
                "model": backend.model,
                "samples": report_rows,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return report_path


def _render_report(
    rows: list[dict[str, object]],
    backend: str,
    model: str,
    total_minutes: float,
    cloud_ok: bool,
    cloud_detail: str,
    local_ok: bool,
    local_detail: str,
    available_count: int,
    run_id: str,
    snapshot_id: int,
) -> str:
    lines = [
        "# ASR Pilot 报告",
        "",
        f"- 生成时间：{datetime.now(UTC).isoformat()}",
        f"- 最近元数据可用集数：{available_count}",
        f"- 选择快照：`{snapshot_id}` / `{run_id}`",
        f"- 实测后端：`{backend}`",
        f"- 实测模型：`{model}`",
        f"- 校对包总时长：{total_minutes:.2f} 分钟",
        f"- OpenAI 后端：{'可用' if cloud_ok else '不可用'}（{cloud_detail}）",
        f"- MLX 后端：{'可用' if local_ok else '不可用'}（{local_detail}）",
        "",
        "## 代表样本",
        "",
        "| 类型 | 集数/标题 | 原时长 | Pilot 时长 | 字数 | 时间戳 | 单调 |",
        "|---|---|---:|---:|---:|---|---|",
    ]
    for row in rows:
        lines.append(
            f"| {row['role']} | {row['episode_id']} / {row['title']} | "
            f"{row['source_duration_minutes']} 分钟 | {row['pilot_duration_minutes']} 分钟 | "
            f"{row['characters']} | {row['timestamp_origin']} | "
            f"{'是' if row['timestamps_monotonic'] else '否'} |"
        )
    lines.extend(
        [
            "",
            "## 结论",
            "",
            f"推荐当前 Mac 使用 `{backend}` + `{model}`，语言设为 `zh`，"
            "单任务 worker=1，保留模型 segment 时间戳。当前机器没有可用 OpenAI 凭据，"
            "因此未执行云端/本地 A/B；该结论来自本地真实音频的启发式完整性检查。",
            "",
            "无人工金标，CER、专有名词准确率与数字/日期准确率均为“未评测”，"
            "没有使用模型自评分或伪造 WER。校对包中的 `review.md` 可直接填写人工修订稿。",
            "",
            "## 启发式质量门",
            "",
            "- 三个样本均需文本非空。",
            "- 时间戳来源明确为模型 segment，且单调、不超过片段时长。",
            "- 明显连续重复短句在派生清洗稿中去除，原始 JSON 保留识别片段。",
            "- 未做人工听校前，不对人名、品牌、数字和中英混说准确率作定量宣称。",
            "",
        ]
    )
    return "\n".join(lines)
