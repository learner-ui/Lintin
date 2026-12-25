from __future__ import annotations

from podcast_news_lab.search.related import rank_related_episodes


def test_rank_related_episodes_prefers_topic_matches_across_podcasts() -> None:
    ranked = rank_related_episodes(
        {
            "id": 375,
            "podcast_id": 33,
            "title": "No.215 华为不造车，鸿蒙智行到底是什么？",
            "description": "华为参与汽车行业，讨论问界、赛力斯和智能汽车。",
        },
        [
            {
                "id": 14,
                "podcast_id": 1,
                "title": "小米汽车宣布新产品系列",
                "description": "新能源车市场的新产品。",
            },
            {
                "id": 99,
                "podcast_id": 77,
                "title": "咖啡豆：春季旅行攻略",
                "description": "城市生活与出行。",
            },
        ],
    )

    assert ranked
    assert ranked[0].episode_id == 14
    assert "汽车" in ranked[0].title_hits


def test_rank_related_episodes_keeps_same_podcast_bonus_explicit() -> None:
    ranked = rank_related_episodes(
        {
            "id": 10,
            "podcast_id": 3,
            "title": "华为与汽车产业",
            "description": "智能汽车与手机业务。",
        },
        [
            {
                "id": 11,
                "podcast_id": 3,
                "title": "本播客：智能汽车观察",
                "description": "汽车产业趋势。",
            },
            {
                "id": 12,
                "podcast_id": 4,
                "title": "华为手机与汽车",
                "description": "智能汽车产业。",
            },
        ],
    )

    assert [item.episode_id for item in ranked[:2]] == [11, 12]


def test_rank_related_episodes_returns_empty_without_evidence() -> None:
    ranked = rank_related_episodes(
        {"id": 1, "podcast_id": 1, "title": "独特标题", "description": "独特说明"},
        [{"id": 2, "podcast_id": 2, "title": "完全不同", "description": "没有共同主题"}],
    )

    assert ranked == ()


def test_rank_related_episodes_keeps_latin_description_hits_token_exact() -> None:
    ranked = rank_related_episodes(
        {
            "id": 1,
            "podcast_id": 3,
            "title": "OpenAI API performance",
            "description": "OpenAI API latency and performance.",
        },
        [
            {
                "id": 2,
                "podcast_id": 3,
                "title": "Unrelated release",
                "description": "OpenAIX APIX latency.",
            },
            {
                "id": 3,
                "podcast_id": 3,
                "title": "Another release",
                "description": "OpenAI API latency.",
            },
        ],
    )

    assert [item.episode_id for item in ranked] == [3]
    assert ranked[0].description_hits[:2] == ("openai", "api")
