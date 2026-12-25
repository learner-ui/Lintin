"""Bounded repair of missing mindmap labels after a completed model response."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

from podcast_news_lab.episodes.translation_mindmap import mindmap_nodes, untranslated

MAX_REPAIR_BATCHES = 4
NODES_PER_BATCH = 16
CHARACTERS_PER_BATCH = 4_000


def checked_labels(nodes: Any, expected: list[dict[str, str]], language: str) -> dict[str, str]:
    if not isinstance(nodes, list):
        raise ValueError("Translation mindmap nodes must be a list")
    sources = {node["id"]: node["text"] for node in expected}
    labels: dict[str, str] = {}
    seen: set[str] = set()
    for node in nodes:
        if not isinstance(node, dict):
            raise ValueError("Translation mindmap node must contain id and text")
        key, value = node.get("id"), node.get("text")
        if not isinstance(key, str) or key not in sources or key in seen:
            raise ValueError("Translation mindmap has duplicate or unknown node ids")
        seen.add(key)
        if not isinstance(value, str):
            raise ValueError("Translation mindmap node text must be a string")
        if not untranslated(sources[key], value, language):
            labels[key] = value.strip()
    return labels


def repair_mindmap_labels(
    output: dict[str, Any],
    *,
    source: dict[str, Any],
    source_json: str,
    language_code: str,
    language_label: str,
    provider_id: int | None,
    episode_id: int,
    source_meta: dict[str, Any],
    get_prompt: Callable[..., Any],
    run_ai: Callable[..., dict[str, Any]],
) -> dict[str, Any]:
    # Legacy tree output is still validated by the existing complete-tree gate.
    if "mindmap_nodes" not in output:
        return output
    expected = mindmap_nodes(source["knowledge"]["mindmap"])
    labels = checked_labels(output["mindmap_nodes"], expected, language_code)
    missing = [node for node in expected if node["id"] not in labels]
    if not missing:
        return output
    batches: list[list[dict[str, str]]] = []
    for node in missing:
        if (
            not batches
            or len(batches[-1]) >= NODES_PER_BATCH
            or (
                sum(len(item["text"]) for item in batches[-1]) + len(node["text"])
                > CHARACTERS_PER_BATCH
            )
        ):
            batches.append([])
        batches[-1].append(node)
    if len(batches) > MAX_REPAIR_BATCHES:
        raise ValueError("Translation mindmap is incomplete: bounded repair limit exceeded")

    for index, batch in enumerate(batches):
        prompt = get_prompt("episode.translate.mindmap.repair").render(
            language_code=language_code,
            language_label=language_label,
            source_payload_json=source_json,
            translated_nodes_json=json.dumps(labels, ensure_ascii=False),
            missing_nodes_json=json.dumps(batch, ensure_ascii=False),
        )

        def validate(repaired: dict[str, Any], inventory=batch) -> dict[str, Any]:
            values = checked_labels(repaired.get("mindmap_nodes"), inventory, language_code)
            if len(values) != len(inventory):
                raise ValueError("Translation mindmap repair is incomplete")
            return {"mindmap_nodes": [{"id": key, "text": value} for key, value in values.items()]}

        # Same configured provider, one attempt per missing batch. No recursion,
        # whole-episode retry, key change or fallback to untranslated source text.
        result = run_ai(
            task=f"episode_translation_repair_{language_code}",
            episode_id=episode_id,
            system=prompt.system,
            user=prompt.user,
            json_output=True,
            provider_json_format=True,
            provider_id=provider_id,
            prompt_version=prompt.version,
            output_validator=validate,
            citations=[
                {
                    **source_meta,
                    "repair_batch": index + 1,
                    "repair_batch_count": len(batches),
                    "repair_node_ids": [node["id"] for node in batch],
                }
            ],
        )
        labels.update(checked_labels(result["output"]["mindmap_nodes"], batch, language_code))
    return {
        **output,
        "mindmap_nodes": [{"id": node["id"], "text": labels[node["id"]]} for node in expected],
    }
