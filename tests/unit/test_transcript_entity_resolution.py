from __future__ import annotations

from podcast_news_lab.transcript_entity_resolution import (
    EntitySearchResult,
    apply_web_verified_resolutions,
    resolve_entity_candidates,
)


def test_web_evidence_accepts_chinese_homophone_and_keeps_audit_sources() -> None:
    queries: list[str] = []

    def search(query: str, limit: int) -> list[EntitySearchResult]:
        queries.append(query)
        assert limit == 5
        return [
            EntitySearchResult(
                title="丝芙兰中国门店",
                url="https://www.sephora.cn/",
                excerpt="丝芙兰美妆集合店",
            )
        ]

    decisions = resolve_entity_candidates(
        [
            {
                "segment_id": "s1",
                "source_text": "思富兰",
                "candidate_text": "丝芙兰",
                "context_hint": "美妆集合店",
                "confidence": 0.96,
            }
        ],
        segment_text_by_id={"s1": "思富兰中国结束合作"},
        search=search,
    )

    assert decisions[0]["status"] == "accepted"
    assert "思富兰 丝芙兰 美妆集合店" in queries[0]
    assert decisions[0]["sources"][0]["url"] == "https://www.sephora.cn/"

    output = apply_web_verified_resolutions(
        {
            "segments": [
                {
                    "segment_id": "s1",
                    "corrected_text": "思富兰中国结束合作",
                    "decision": "unchanged",
                    "changes": [],
                }
            ]
        },
        decisions,
    )
    assert output["segments"][0]["corrected_text"] == "丝芙兰中国结束合作"
    assert output["segments"][0]["changes"][0]["evidence"] == "web_verified"
    assert output["applied_web_resolutions"][0]["target_text"] == "丝芙兰"


def test_web_evidence_accepts_seedance_from_trusted_source() -> None:
    decisions = resolve_entity_candidates(
        [
            {
                "segment_id": "s1",
                "source_text": "C Dance",
                "candidate_text": "Seedance",
                "confidence": 0.95,
            }
        ],
        segment_text_by_id={"s1": "字节旗下的 C Dance 视频模型"},
        search=lambda _query, _limit: [
            EntitySearchResult(
                title="Seedance 2.0 正式发布",
                url="https://seed.bytedance.com/zh/blog/official-launch-of-seedance-2-0",
                excerpt="Seedance 2.0 已上线即梦AI",
            )
        ],
    )

    assert decisions[0]["status"] == "accepted"
    assert decisions[0]["confidence"] >= 0.95


def test_web_evidence_can_infer_canonical_alias_when_model_only_merged_tokens() -> None:
    decisions = resolve_entity_candidates(
        [
            {
                "segment_id": "s1",
                "source_text": "CDANCE",
                "candidate_text": "",
                "context_hint": "视频生成模型",
                "confidence": 0.86,
            }
        ],
        segment_text_by_id={"s1": "接入了 CDANCE 2"},
        search=lambda _query, _limit: [
            EntitySearchResult(
                title="Seedance 2.0 正式发布",
                url="https://seed.bytedance.com/zh/blog/official-launch-of-seedance-2-0",
                excerpt="Seedance 2.0 视频生成模型",
            )
        ],
    )

    assert decisions[0]["status"] == "accepted"
    assert decisions[0]["target_text"] == "Seedance"


def test_verified_alias_propagates_to_spacing_and_case_variants_in_the_batch() -> None:
    decisions = [
        {
            "segment_id": "s1",
            "source_text": "C Dance",
            "target_text": "Seedance",
            "candidate_confidence": 0.95,
            "confidence": 0.95,
            "status": "accepted",
            "reason": "verified",
            "query": "C Dance video model",
            "sources": [
                {
                    "title": "Seedance 2.0 正式发布",
                    "url": "https://seed.bytedance.com/zh/blog/official-launch-of-seedance-2-0",
                    "excerpt": "Seedance 2.0 视频生成模型",
                }
            ],
        }
    ]

    output = apply_web_verified_resolutions(
        {
            "segments": [
                {
                    "segment_id": "s1",
                    "corrected_text": "模型 C Dance 形成商业闭环",
                    "decision": "unchanged",
                    "changes": [],
                },
                {
                    "segment_id": "s2",
                    "corrected_text": "接入 C DANCE 2",
                    "decision": "unchanged",
                    "changes": [],
                },
                {
                    "segment_id": "s3",
                    "corrected_text": "使用 CDANCE 生成素材",
                    "decision": "unchanged",
                    "changes": [],
                },
            ]
        },
        decisions,
    )

    assert [item["corrected_text"] for item in output["segments"]] == [
        "模型 Seedance 形成商业闭环",
        "接入 Seedance 2",
        "使用 Seedance 生成素材",
    ]
    assert len(output["applied_web_resolutions"]) == 3


def test_web_evidence_fails_closed_on_search_error_and_weak_sources() -> None:
    failed = resolve_entity_candidates(
        [
            {
                "segment_id": "s1",
                "source_text": "极梦",
                "candidate_text": "即梦",
                "confidence": 0.95,
            }
        ],
        segment_text_by_id={"s1": "极梦推出视频工具"},
        search=lambda _query, _limit: (_ for _ in ()).throw(RuntimeError("offline")),
    )
    assert failed[0]["status"] == "search_failed"

    weak = resolve_entity_candidates(
        [
            {
                "segment_id": "s1",
                "source_text": "极梦",
                "candidate_text": "即梦",
                "confidence": 0.95,
            }
        ],
        segment_text_by_id={"s1": "极梦推出视频工具"},
        search=lambda _query, _limit: [
            EntitySearchResult(
                title="视频工具讨论",
                url="https://example.org/post",
                excerpt="没有目标词",
            )
        ],
    )
    assert weak[0]["status"] == "rejected"
    assert weak[0]["sources"] == []


def test_episode_context_accepts_known_podcast_author_without_network_search() -> None:
    def fail_if_called(_query: str, _limit: int) -> list[EntitySearchResult]:
        raise AssertionError("known episode metadata should not require web search")

    decisions = resolve_entity_candidates(
        [
            {
                "segment_id": "s1",
                "source_text": "生动活泼",
                "candidate_text": "声动活泼",
                "context_hint": "节目开场自我介绍",
                "confidence": 0.96,
            }
        ],
        segment_text_by_id={"s1": "这里是生动活泼的节目"},
        context_terms=["声动活泼"],
        search=fail_if_called,
    )

    assert decisions[0]["status"] == "accepted_context"
    assert decisions[0]["target_text"] == "声动活泼"
