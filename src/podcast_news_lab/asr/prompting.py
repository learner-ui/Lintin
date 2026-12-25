from __future__ import annotations

import html
import re
from collections.abc import Mapping
from typing import Any

HTML_TAG = re.compile(r"<[^>]+>")
URL = re.compile(r"https?://\S+")
SPACE = re.compile(r"\s+")

FIDELITY_PREFIX = (
    "声动早咖啡中文播客逐字转录。忠实记录原话，不改写，不概括，不删减口语。"
    "保留“等等、他们、之前、将会、能够、的、地、了、上”等实际说出的词。"
)


def plain_metadata(value: object) -> str:
    text = html.unescape(str(value or ""))
    text = HTML_TAG.sub(" ", text)
    text = URL.sub(" ", text)
    return SPACE.sub(" ", text).strip()


def build_initial_prompt(row: Mapping[str, Any], max_chars: int = 1600) -> str:
    title = plain_metadata(row.get("title"))
    description = plain_metadata(row.get("description"))
    prompt = f"{FIDELITY_PREFIX} 本集标题：{title}。节目简介：{description}"
    return prompt[:max_chars].rstrip()
