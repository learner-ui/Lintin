"""Versioned corrected-transcript metadata rules."""

from __future__ import annotations

VERSION_LINE = "> 版本：按人工样本格式复核的多本地解码忠实审校稿（非人工金标准）"


def replace_version_line(prefix: str) -> str:
    lines = prefix.splitlines()
    for index, line in enumerate(lines):
        if line.startswith("> 版本："):
            lines[index] = VERSION_LINE
            return "\n".join(lines).rstrip()
    raise ValueError("missing transcript version line")
