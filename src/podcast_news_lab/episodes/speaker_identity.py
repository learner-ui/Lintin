"""Read-only speaker display names grounded in existing episode evidence."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import Any

from podcast_news_lab.presentation.episode_text import plain_text
from podcast_news_lab.transcript_cleanup_rules import normalize_cleanup_candidate

_ANONYMOUS = re.compile(r"^(?:[A-Z]|\d+|speaker[ _-]?\d+|unknown(?: speaker)?)$", re.I)
_CREDIT = re.compile(
    r"^[【\[（(]?\s*(?:(?:本期|本集)\s*)?"
    r"(主播|主持人?|嘉宾|人物|对谈嘉宾|hosts?|guests?|speakers?)"
    r"\s*[】\]）)]?\s*[:：]?\s*(.*)$",
    re.I,
)
_NEXT_SECTION = re.compile(
    r"^(?:幕后|制作|主要话题|话题|时间|收听|延伸|关于|商务|加入|关注|相关|"
    r"chapters?|credits?|production|links?|about)",
    re.I,
)
_NAME = re.compile(
    r"(?:[\u4e00-\u9fff·]{2,8}(?:[A-Za-z0-9]+)?|"
    r"[A-Za-z][A-Za-z'’.-]*(?: [A-Za-z][A-Za-z'’.-]*){0,3})$"
)


def _credits(description: str) -> dict[str, tuple[str, str]]:
    lines = [
        plain_text(line).strip()
        for line in re.split(
            r"(?:</(?:p|div|li|h[1-6])>|<br\s*/?>|\n)",
            description,
            flags=re.I,
        )
    ]
    names: dict[str, tuple[str, str]] = {}
    role = ""
    for line in filter(None, lines):
        match = _CREDIT.fullmatch(line)
        if match:
            role, line = match.groups()
            if not line:
                continue
        elif not role or _NEXT_SECTION.match(line):
            role = ""
            continue
        # Keep comma-separated cohosts. If the remainder is a biography, only
        # its leading name is a credit; never assign voices by this list order.
        parts = [part.strip() for part in re.split(r"[，,、/／&]|\s+and\s+", line)]
        leading = re.split(r"[，,：:]", line, maxsplit=1)[0]
        candidates = parts if all(_NAME.fullmatch(name) for name in parts) else [leading]
        if not candidates or not all(_NAME.fullmatch(name) for name in candidates):
            role = ""
            continue
        for name in candidates:
            names[name] = (role, f"{role}: {line}")
    return names


def resolve_speaker_names(
    sentences: Sequence[Mapping[str, Any]],
    description: str,
    diarization: Mapping[str, Any] | None = None,
) -> dict[str, dict[str, str]]:
    """Never assign people to voices from the order of names in show notes."""
    speaker_ids = list(
        dict.fromkeys(
            str(item.get("speaker") or "").strip() for item in sentences if item.get("speaker")
        )
    )
    resolved: dict[str, dict[str, str]] = {}
    for person in (diarization or {}).get("speakers") or []:
        speaker_id = str(person.get("speaker_id") or "")
        name = str(person.get("display_name") or "").strip()
        if speaker_id in speaker_ids and name and not _ANONYMOUS.fullmatch(name):
            resolved[speaker_id] = {
                "display_name": name,
                "source": "diarization",
                "evidence": name,
            }

    credits = _credits(description)
    conflicting_speakers: set[str] = set()
    for speaker_id in speaker_ids:
        if speaker_id in resolved or not _ANONYMOUS.fullmatch(speaker_id):
            continue
        if speaker_id.lower().startswith("unknown"):
            continue
        matches: dict[str, str] = {}
        for sentence in sentences:
            if sentence.get("speaker") != speaker_id:
                continue
            text = normalize_cleanup_candidate(str(sentence.get("text") or ""))
            for name in credits:
                introduction = re.search(
                    r"(?:^|[。！？!?，,]\s*)(?:大家好[，,]\s*)?"
                    r"(?:我是|我叫|I am\s+|I'm\s+|I’m\s+|my name is\s+)"
                    r"\s*(?:来自[^，。！？]{1,30}的)?"
                    + re.escape(name)
                    + r"(?=$|[\s，。！？,.!?;；])",
                    text,
                    re.I,
                )
                if introduction:
                    matches[name] = introduction.group(0).strip("，,。 ")
        if len(matches) == 1:
            name, quote = next(iter(matches.items()))
            resolved[speaker_id] = {
                "display_name": name,
                "source": "self_introduction_and_credits",
                "evidence": f"{quote} | {credits[name][1]}",
            }
        elif len(matches) > 1:
            conflicting_speakers.add(speaker_id)

    # A sole voice and sole host credit can repair an ASR spelling of the host.
    # Guest/cohost credits or conflicting introductions defeat that fallback.
    hosts = {
        name: evidence
        for name, (role, evidence) in credits.items()
        if re.fullmatch(r"主播|主持人?|hosts?", role, re.I)
    }
    if len(speaker_ids) == 1 and len(hosts) == 1 and len(credits) == 1:
        speaker_id = speaker_ids[0]
        if (
            speaker_id not in resolved
            and speaker_id not in conflicting_speakers
            and _ANONYMOUS.fullmatch(speaker_id)
            and not speaker_id.lower().startswith("unknown")
        ):
            name, evidence = next(iter(hosts.items()))
            resolved[speaker_id] = {
                "display_name": name,
                "source": "single_host_credit",
                "evidence": evidence,
            }
    return resolved
