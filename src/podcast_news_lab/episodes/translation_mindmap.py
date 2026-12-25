"""Stable node identities for translation; authored hierarchy stays source-owned."""

from __future__ import annotations

import re
from typing import Any


def mindmap_nodes(tree: Any, path: str = "0") -> list[dict[str, str]]:
    if isinstance(tree, str):
        return [{"id": path, "text": tree}]
    if not isinstance(tree, dict):
        return []
    return [{"id": path, "text": str(tree.get("name") or "")}] + [
        node
        for index, child in enumerate(tree.get("children") or [])
        for node in mindmap_nodes(child, f"{path}.{index}")
    ]


def untranslated(source: str, target: str, language: str) -> bool:
    # Brand names/numbers may legitimately be identical. CJK prose is not an
    # English translation; this also detects old source-fallback saved runs.
    return (bool(source.strip()) and not target.strip()) or (
        language == "en"
        and target.strip() == source.strip()
        and len(re.findall(r"[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]", source)) >= 2
    )


def complete_mindmap(source: Any, translated: Any, language: str) -> bool:
    expected = mindmap_nodes(source)
    # A title-only fallback is not a knowledge tree.
    if len(expected) <= 1:
        return True
    actual = mindmap_nodes(translated)
    return len(actual) == len(expected) and all(
        a["id"] == b["id"] and not untranslated(a["text"], b["text"], language)
        for a, b in zip(expected, actual, strict=True)
    )


def translated_node_tree(source: Any, nodes: Any, language: str) -> Any:
    expected = mindmap_nodes(source)
    if not isinstance(nodes, list) or len(nodes) != len(expected):
        raise ValueError("Translation mindmap has missing nodes")
    labels: dict[str, str] = {}
    for node in nodes:
        if not isinstance(node, dict) or not isinstance(node.get("text"), str):
            raise ValueError("Translation mindmap node must contain id and text")
        key = node.get("id")
        if not isinstance(key, str) or key in labels:
            raise ValueError("Translation mindmap has duplicate or invalid node ids")
        labels[key] = node["text"].strip()
    if set(labels) != {node["id"] for node in expected} or any(
        untranslated(node["text"], labels[node["id"]], language) for node in expected
    ):
        raise ValueError("Translation mindmap is incomplete")

    def project(tree: Any, path: str = "0") -> Any:
        if isinstance(tree, str):
            return labels[path]
        return {
            **tree,
            "name": labels[path],
            "children": [
                project(child, f"{path}.{i}") for i, child in enumerate(tree.get("children") or [])
            ],
        }

    return project(source)
