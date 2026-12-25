from __future__ import annotations

from podcast_news_lab.ask.legacy_citation_projection import (
    build_corrected_windows,
    contains_term,
    filter_ranked_section_citations,
    normalize_for_matching,
    project_corrected_sections,
    rank_expanded_citations,
    select_sparse_context_rows,
)


def test_matching_normalizes_cjk_spacing_and_preserves_fuzzy_edge_guard() -> None:
    assert normalize_for_matching("大 食 代 。") == "大食代。"
    assert contains_term("大食代", normalize_for_matching("大 食 代 因 为 商场变化而退场"))
    assert contains_term("国际足联", normalize_for_matching("国际足联讨论世界杯"))
    # Three-character terms may not accept a one-character edge substitution.
    assert not contains_term("大食代", normalize_for_matching("大食带"))
    assert not contains_term("天气", normalize_for_matching("今天很晴朗"))


def test_build_corrected_windows_maps_outline_boundaries_and_skips_unknown_sections() -> None:
    sections = [
        {"title": "开场", "paragraphs": ["欢迎"]},
        {"title": "主题", "paragraphs": ["第一段"]},
        {"title": "没有时间", "paragraphs": ["忽略"]},
        {"title": "结尾", "paragraphs": ["再见"]},
    ]
    outline = [
        {"title": "主题", "start_seconds": 30},
        {"title": "结尾", "start_seconds": 90},
    ]

    assert build_corrected_windows(sections, outline) == [
        {"start": 0.0, "end": 30.0, "text": "欢迎"},
        {"start": 30.0, "end": 90.0, "text": "第一段"},
        {"start": 90.0, "end": None, "text": "再见"},
    ]


def test_project_corrected_sections_keeps_episode_scope_and_truncates_output() -> None:
    artifact = {
        "episode_id": 7,
        "episode_title": "测试节目",
        "podcast_title": "测试播客",
        "podcast_image_url": None,
    }
    sections = [
        {
            "title": "商业权益",
            "paragraphs": [
                "无关段落。" * 80,
                "国际足联重新讨论世界杯商业权益安排。" * 40,
            ],
        }
    ]
    projected = project_corrected_sections(
        artifact,
        sections,
        [{"title": "商业权益", "start_seconds": 12}],
        score_terms=["国际足联"],
        anchor_terms=["商业权益"],
        episode_scoped=True,
        truncate_text=lambda value, limit: value[:limit],
    )

    assert len(projected) == 1
    assert projected[0]["episode_id"] == 7
    assert projected[0]["start_seconds"] == 12.0
    assert projected[0]["relevance_score"] == 12 + 4
    assert len(projected[0]["text"]) == 420
    assert projected[0]["matched_terms"] == ["商业权益", "国际足联"]


def test_filter_ranked_sections_applies_threshold_and_per_episode_cap() -> None:
    results = [
        {"episode_id": 1, "start_seconds": 10, "relevance_score": 20},
        {"episode_id": 1, "start_seconds": 20, "relevance_score": 19},
        {"episode_id": 1, "start_seconds": 30, "relevance_score": 18},
        {"episode_id": 2, "start_seconds": 40, "relevance_score": 10},
    ]

    filtered = filter_ranked_section_citations(results, limit=5)

    assert [(item["episode_id"], item["start_seconds"]) for item in filtered] == [
        (1, 10),
        (1, 20),
    ]


def test_sparse_selection_and_expanded_ranking_are_deterministic() -> None:
    rows = [{"id": index} for index in range(5)]
    assert select_sparse_context_rows(rows, 3) == [rows[0], rows[2], rows[4]]
    assert select_sparse_context_rows(rows, 1) == [rows[0]]

    contexts = [
        {"episode_id": 2, "start_seconds": 20, "relevance_score": 3, "rank": 0},
        {"episode_id": 1, "start_seconds": 10, "relevance_score": 3, "rank": -1},
    ]
    assert rank_expanded_citations(contexts, 2) == [contexts[1], contexts[0]]
