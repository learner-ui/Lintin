"""Pure knowledge and insight projections used by episode read models."""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path
from typing import Any

from podcast_news_lab.download.integrity import sha256_file
from podcast_news_lab.episodes.knowledge import extract_outline
from podcast_news_lab.presentation import plain_text
from podcast_news_lab.transcript_cleanup_rules import detect_transcript_language
from podcast_news_lab.transcript_text import parse_markdown_sections


def build_knowledge_evidence_packet(
    sections: list[dict[str, Any]], outline: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Build a bounded packet that preserves whole-episode editorial coverage."""
    usable = [section for section in sections if str(section.get("title")) != "开场"]
    if not usable:
        return []
    timestamp_by_title = {str(item["title"]): item.get("start_seconds") for item in outline}
    per_section_limit = min(620, max(320, 6_200 // len(usable)))
    evidence_markers = (
        "因为",
        "因此",
        "所以",
        "为了",
        "从而",
        "不过",
        "但是",
        "认为",
        "表示",
        "显示",
        "意味着",
        "增长",
        "下降",
        "超过",
        "低于",
        "担心",
        "风险",
        "计划",
        "预计",
    )
    boilerplate_markers = (
        "感谢收听",
        "下期再见",
        "商务合作",
        "投稿链接",
        "评论区",
        "节目制作",
        "声音设计",
        "赞助",
    )
    packet: list[dict[str, Any]] = []

    opening = next(
        (section for section in sections if str(section.get("title")) == "开场"),
        None,
    )
    if opening is not None:
        overview_markers = (
            "今天",
            "上半部分",
            "之后",
            "有关",
            "话题",
            "先来了解",
            "会和",
        )
        overview_sentences: list[str] = []
        for paragraph in opening.get("paragraphs") or []:
            overview_sentences.extend(
                sentence.strip()
                for sentence in re.findall(r"[^。！？!?]+[。！？!?]?", str(paragraph))
                if sentence.strip()
                and len(sentence.strip()) >= 18
                and any(marker in sentence for marker in overview_markers)
                and not any(marker in sentence for marker in boilerplate_markers)
            )
        if overview_sentences:
            packet.append(
                {
                    "section_order": 0,
                    "section_role": "episode_overview",
                    "coverage_required": False,
                    "title": "节目导览",
                    "start_seconds": 0.0,
                    "source_excerpts": overview_sentences[:4],
                }
            )

    for section_order, section in enumerate(usable, start=1):
        sentences: list[str] = []
        for paragraph in section.get("paragraphs") or []:
            sentences.extend(
                sentence.strip()
                for sentence in re.findall(r"[^。！？!?]+[。！？!?]?", str(paragraph))
                if sentence.strip()
                and not sentence.strip().endswith(("？", "?"))
                and not any(marker in sentence for marker in boilerplate_markers)
            )
        if not sentences:
            continue
        ranked: list[tuple[float, int, str]] = []
        for index, sentence in enumerate(sentences):
            score = 1.0
            if index == 0:
                score += 6
            score += min(len(re.findall(r"\d+(?:\.\d+)?", sentence)), 4) * 2
            score += min(len(re.findall(r"[A-Za-z][A-Za-z0-9.+-]+", sentence)), 4)
            score += sum(2 for marker in evidence_markers if marker in sentence)
            if 28 <= len(sentence) <= 180:
                score += 2
            ranked.append((score, index, sentence))
        ranked.sort(key=lambda item: (-item[0], item[1]))
        selected: list[tuple[int, str]] = []
        selected_chars = 0
        for _, index, sentence in ranked:
            if selected_chars + len(sentence) > per_section_limit and selected:
                continue
            selected.append((index, sentence))
            selected_chars += len(sentence)
            if len(selected) >= 5 or selected_chars >= per_section_limit:
                break
        selected.sort(key=lambda item: item[0])
        title = str(section["title"])
        packet.append(
            {
                "section_order": section_order,
                "section_role": "content_section",
                "coverage_required": True,
                "title": title,
                "start_seconds": timestamp_by_title.get(title),
                "source_excerpts": [sentence for _, sentence in selected],
            }
        )
    return packet


def build_keywords(markdown: str, outline: list[dict[str, Any]]) -> list[dict[str, Any]]:
    stop = {
        "AI",
        "CEO",
        "GDP",
        "THE",
        "AND",
        "FOR",
        "WITH",
        "THIS",
        "THAT",
    }
    english = Counter(
        token
        for token in re.findall(r"[A-Za-z][A-Za-z0-9.+-]{1,30}", markdown)
        if token.upper() not in stop
    )
    result = [
        {"keyword": token, "count": count, "source": "transcript"}
        for token, count in english.most_common(10)
    ]
    for item in outline[:8]:
        heading = str(item["title"])
        if not any(entry["keyword"] == heading for entry in result):
            result.append({"keyword": heading, "count": 1, "source": "heading"})
    return result[:16]


def build_insights(
    episode_id: int,
    title: str,
    description: str,
    corrected_path: Path,
) -> dict[str, Any]:
    markdown = corrected_path.read_text(encoding="utf-8")
    markdown_title, sections = parse_markdown_sections(markdown)
    outline = extract_outline(episode_id, sections)
    clean_description = plain_text(description)
    transcript_language = detect_transcript_language(
        [
            str(paragraph)
            for section in sections
            for paragraph in section.get("paragraphs") or []
        ]
        or [clean_description]
    )
    description_language = detect_transcript_language([clean_description])
    promotional_markers = ("幕后制作", "商务合作", "加入我们", "点此收听")
    if (
        clean_description
        and len(clean_description) <= 360
        and not any(marker in clean_description for marker in promotional_markers)
        and (
            transcript_language == "unknown"
            or description_language == "unknown"
            or description_language == transcript_language
        )
    ):
        summary = clean_description
    else:
        topics = "、".join(item["title"] for item in outline[:9])
        if transcript_language == "en":
            english_topics = ", ".join(item["title"] for item in outline[:9])
            summary = (
                f"This episode covers {english_topics}. Each chapter links to the original audio."
                if english_topics
                else "This episode has a faithful transcript with timestamped chapters."
            )
        else:
            summary = (
                f"本集依次讨论{topics}。章节均可跳转原音频。"
                if topics
                else "本集已生成带时间戳的忠实逐字稿。"
            )
    mindmap = {
        "name": markdown_title or title,
        "children": [
            {
                "name": item["title"],
                "timestamp": item["start_seconds"],
                "children": ([{"name": item["preview"][:72]}] if item.get("preview") else []),
            }
            for item in outline
        ],
    }
    return {
        "summary": summary,
        "outline": outline,
        "mindmap": mindmap,
        "keywords": build_keywords(markdown, outline),
        "top_takeaways": [item["title"] for item in outline[:7]],
        "generator": "audio-backed-headings-plus-rss-v1",
        "source_sha256": sha256_file(corrected_path),
    }
