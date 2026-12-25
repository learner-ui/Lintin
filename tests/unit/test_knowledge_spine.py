import json
from copy import deepcopy

import pytest

from podcast_news_lab.episodes.knowledge_spine import (
    assemble_spine_output,
    build_spine_outline,
    build_spine_source_catalog,
    validate_spine_plan,
)
from podcast_news_lab.episodes.knowledge_spine_service import EditorialSpineKnowledgeGeneration

SEGMENTS = [
    {"id": "s0", "start_seconds": 2.0, "text": "戴森推出新产品，进入口腔护理市场。"},
    {"id": "s1", "start_seconds": 8.5, "text": "产品集成摄像头和冲牙功能，试图解决清洁死角。"},
    {"id": "s2", "start_seconds": 20.0, "text": "传统金店加盟门店在金价上涨后持续收缩。"},
]


def plan():
    return {
        "chapters": [
            {
                "title": "戴森以口腔护理寻找个人护理增长点",
                "start_source_index": 0,
                "end_source_index": 1,
                "topics": [
                    {
                        "title": "Camera Jet切入口腔护理",
                        "focus": "产品功能与业务扩张",
                        "summary_sentence": "戴森通过集成摄像头与冲牙功能的产品进入口腔护理市场",
                        "start_source_index": 0,
                        "end_source_index": 1,
                    }
                ],
            },
            {
                "title": "金价上涨挤压传统金店加盟模式",
                "start_source_index": 2,
                "end_source_index": 2,
                "topics": [
                    {
                        "title": "加盟门店持续收缩",
                        "focus": "金价变化对加盟模式的影响",
                        "summary_sentence": "金价上涨压缩传统金店的溢价空间并推动加盟门店收缩",
                        "start_source_index": 2,
                        "end_source_index": 2,
                    }
                ],
            },
        ]
    }


def renderer():
    return {
        "summary": "戴森进入口腔护理市场，传统金店加盟模式则受到金价上涨挤压。",
        "takeaways": ["产品功能成为戴森扩张口腔护理的切入口"],
        "mindmap": {
            "name": "model root is replaced",
            "children": [
                {
                    "chapter_index": 0,
                    "children": [
                        {
                            "topic_index": 0,
                            "children": [
                                {
                                    "name": "戴森借助新产品切入口腔护理",
                                    "source_quote": "戴森推出新产品，进入口腔护理市场。",
                                }
                            ],
                        }
                    ],
                },
                {
                    "chapter_index": 1,
                    "children": [
                        {
                            "topic_index": 0,
                            "children": [
                                {
                                    "name": "金店加盟门店数量减少",
                                    "source_quote": "传统金店加盟门店在金价上涨后持续收缩。",
                                }
                            ],
                        }
                    ],
                },
            ],
        },
        "keywords": [],
        "highlights": [],
        "qa": [],
        "coverage": [],
    }


def test_source_catalog_is_positional_and_does_not_expose_segment_ids():
    catalog = build_spine_source_catalog(SEGMENTS)

    assert [item["source_index"] for item in catalog] == [0, 1, 2]
    assert all("id" not in item and "segment_id" not in item for item in catalog)
    assert catalog[1]["start_seconds"] == 8.5


def test_plan_requires_ordered_source_ranges_and_normalizes_only_contract_fields():
    result = validate_spine_plan(plan(), SEGMENTS)

    assert result == plan()
    invalid = deepcopy(result)
    invalid["chapters"][1]["topics"][0]["start_source_index"] = 1
    with pytest.raises(ValueError, match="outside its chapter"):
        validate_spine_plan(invalid, SEGMENTS)


def test_outline_is_built_from_topic_sentences_and_server_timestamps():
    outline = build_spine_outline(plan(), SEGMENTS)

    assert outline == [
        {
            "title": "戴森以口腔护理寻找个人护理增长点",
            "start_seconds": 2.0,
            "preview": "戴森通过集成摄像头与冲牙功能的产品进入口腔护理市场。",
        },
        {
            "title": "金价上涨挤压传统金店加盟模式",
            "start_seconds": 20.0,
            "preview": "金价上涨压缩传统金店的溢价空间并推动加盟门店收缩。",
        },
    ]


def test_assembly_locks_root_outline_and_three_level_identity():
    result = assemble_spine_output(
        renderer(),
        plan(),
        episode_title="戴森进入电动牙刷领域，传统金店加盟持续收缩",
        segments=SEGMENTS,
        transcript="".join(segment["text"] for segment in SEGMENTS),
    )

    assert result["mindmap"]["name"] == "戴森进入电动牙刷领域，传统金店加盟持续收缩"
    assert [item["title"] for item in result["outline"]] == [
        "戴森以口腔护理寻找个人护理增长点",
        "金价上涨挤压传统金店加盟模式",
    ]
    assert result["mindmap"]["children"][0]["name"] == result["outline"][0]["title"]
    assert result["mindmap"]["children"][0]["children"][0]["name"] == "Camera Jet切入口腔护理"
    assert result["mindmap"]["children"][0]["children"][0]["children"][0]["source_quote"]


def test_assembly_rejects_missing_fact_or_unverifiable_quote():
    missing_fact = renderer()
    missing_fact["mindmap"]["children"][0]["children"][0]["children"] = []
    with pytest.raises(ValueError, match="must provide a fact"):
        assemble_spine_output(
            missing_fact,
            plan(),
            episode_title="Episode",
            segments=SEGMENTS,
            transcript="".join(segment["text"] for segment in SEGMENTS),
        )
    invalid_quote = renderer()
    invalid_quote["mindmap"]["children"][0]["children"][0]["children"][0][
        "source_quote"
    ] = "外部事实"
    with pytest.raises(ValueError, match="not in the transcript"):
        assemble_spine_output(
            invalid_quote,
            plan(),
            episode_title="Episode",
            segments=SEGMENTS,
            transcript="".join(segment["text"] for segment in SEGMENTS),
        )


def test_spine_reuses_only_a_valid_exact_plan():
    class FakePrompt:
        constraints = ()

        def __init__(self, version, system, user):
            self.prompt_id = "episode.knowledge.spine." + version.split("-")[0]
            self.version = version
            self.system = system
            self.user = user

        def render(self, **kwargs):
            del kwargs
            return self

    prompts = {
        "episode.knowledge.spine.plan": FakePrompt("plan-v1", "plan-system", "plan-user"),
        "episode.knowledge.spine.render": FakePrompt(
            "render-v1", "render-system", "render-user"
        ),
    }
    reused = []

    def reusable_runs(**kwargs):
        reused.append(kwargs)
        return [{"id": "cached-plan", "output_json": json.dumps(plan(), ensure_ascii=False)}]

    calls = []

    def run_ai(**kwargs):
        calls.append(kwargs["task"])
        output = kwargs["output_validator"](renderer())
        return {"run_id": "render-run", "output": output}

    service = EditorialSpineKnowledgeGeneration(
        get_prompt=prompts.__getitem__,
        run_ai=run_ai,
        reusable_runs=reusable_runs,
        language_instructions=lambda _: "",
        plain_text=lambda value: value,
    )
    result = service.generate(
        1,
        episode={
            "title": "测试节目",
            "podcast_title": "测试播客",
            "podcast_author": "测试作者",
            "description": "",
            "duration_seconds": 10,
        },
        transcript="".join(item["text"] for item in SEGMENTS),
        transcript_language="zh",
        segments=SEGMENTS,
        corrected_sha256="a" * 64,
        provider={
            "id": 1,
            "provider_name": "Gemini",
            "base_url": "https://example.com",
            "api_mode": "responses",
            "reasoning_effort": "default",
            "model": "gemini-fixture",
        },
        provider_id=1,
    )

    assert result["output"]["outline"][0]["title"] == plan()["chapters"][0]["title"]
    assert calls == ["knowledge"]
    assert reused[0]["task"] == "knowledge.plan"
