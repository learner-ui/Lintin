from copy import deepcopy

import pytest

from podcast_news_lab.episodes.translation_mindmap import (
    complete_mindmap,
    mindmap_nodes,
    translated_node_tree,
)
from podcast_news_lab.episodes.translation_service import EpisodeTranslationService

TREE = {
    "name": "足球生意",
    "children": [
        {
            "name": "商业动态",
            "kind": "chapter",
            "timestamp": 75.35,
            "children": ["品牌竞争", {"name": "Meta", "children": []}],
        }
    ],
}


def test_flat_labels_reconstruct_full_tree_without_model_owned_structure():
    original = deepcopy(TREE)
    nodes = [
        {"id": node["id"], "text": text}
        for node, text in zip(
            mindmap_nodes(TREE),
            ["Football business", "Business news", "Brand competition", "Meta"],
            strict=True,
        )
    ]
    translated = translated_node_tree(TREE, list(reversed(nodes)), "en")
    assert complete_mindmap(TREE, translated, "en")
    assert translated["children"][0] == {
        "name": "Business news",
        "timestamp": 75.35,
        "kind": "chapter",
        "children": ["Brand competition", {"name": "Meta", "children": []}],
    }
    assert original == TREE
    for invalid in (nodes[:-1], nodes + nodes[:1], [nodes[0]] * len(nodes), mindmap_nodes(TREE)):
        with pytest.raises(ValueError):
            translated_node_tree(TREE, invalid, "en")


def test_legacy_missing_or_copied_tree_requires_retry_and_new_run_rejects_it():
    source = {"knowledge": {"mindmap": TREE}, "transcript": []}
    for tree in ({}, TREE, {"name": "Football business", "children": []}):
        assert not complete_mindmap(TREE, tree, "en")
        with pytest.raises(ValueError, match="incomplete"):
            EpisodeTranslationService.validate_output(
                {"mindmap": tree},
                source=source,
                language_code="en",
                language_label="English",
            )
    with pytest.raises(ValueError, match="incomplete"):
        EpisodeTranslationService.validate_output(
            {}, source=source, language_code="en", language_label="English"
        )
