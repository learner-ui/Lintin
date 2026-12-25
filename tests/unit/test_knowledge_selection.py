import hashlib
from pathlib import Path

import pytest

from podcast_news_lab.knowledge_benchmark import validate_frozen_plan
from podcast_news_lab.prompts.registry import get_prompt


def test_selection_prompt_keeps_source_protocol_and_does_not_change_default():
    definition = get_prompt(
        "episode.knowledge", "episode-knowledge-v57-independent-story-selection"
    )
    prior = get_prompt("episode.knowledge", "episode-knowledge-v52-complete-support-excerpts")
    assert definition.input_schema == prior.input_schema
    assert definition.output_schema == prior.output_schema
    rendered = definition.render(
        language_instructions="中文",
        source_meta_json="{}",
        chapter_plan_json='{"outline":[],"source":"独有来源正文"}',
    )
    assert "独有来源正文" in rendered.user
    assert (
        get_prompt("episode.knowledge").version
        == "episode-knowledge-v43-editorial-summary-compression"
    )


def test_new_selection_implementation_must_be_frozen_before_generation():
    root = Path(__file__).resolve().parents[2]
    files = {
        "prompt_file_sha256": "src/podcast_news_lab/prompts/knowledge_plan.py",
        "base_prompt_file_sha256": "src/podcast_news_lab/prompts/knowledge_editorial.py",
        "planner_file_sha256": "src/podcast_news_lab/episodes/knowledge_planning.py",
    }
    candidate = {
        key: hashlib.sha256((root / value).read_bytes()).hexdigest() for key, value in files.items()
    }
    plan_version = "episode-chapter-outline-v23-substantive-topic-coverage"
    knowledge_version = "episode-knowledge-v57-independent-story-selection"
    candidate.update(plan_version=plan_version, knowledge_version=knowledge_version)
    args = dict(plan_version=plan_version, knowledge_version=knowledge_version)
    with pytest.raises(ValueError, match="freeze its prompt"):
        validate_frozen_plan(root, candidate, **args)
    relative = "src/podcast_news_lab/prompts/knowledge_selection.py"
    candidate["implementation_hashes"] = {
        relative: hashlib.sha256((root / relative).read_bytes()).hexdigest()
    }
    validate_frozen_plan(root, candidate, **args)
    candidate["implementation_hashes"][relative] = "changed"
    with pytest.raises(ValueError, match="Frozen implementation changed"):
        validate_frozen_plan(root, candidate, **args)
