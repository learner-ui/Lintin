"""Library Ask as a podcast guide: scope gate, catalog search, cited recommendations."""

from __future__ import annotations

from podcast_news_lab.api.schemas import AskRequest
from podcast_news_lab.ask.guide import (
    OUT_OF_SCOPE_ANSWER,
    PodcastGuideService,
    gather_candidates,
)
from podcast_news_lab.prompts.registry import get_prompt


class _Model:
    def __init__(self, plan: dict, answer: str = "多听几期。[2]") -> None:
        self.plan, self.answer, self.calls = plan, answer, []

    def __call__(self, **kwargs):
        self.calls.append(kwargs)
        output = self.plan if kwargs.get("json_output") else self.answer
        return {"output": output, "run_id": f"run-{len(self.calls)}", "provider": "p",
                "model": "m", "api_mode": "chat", "reasoning_effort": "low",
                "latency_ms": 1, "usage": {}}  # fmt: skip


def _local(episode_id, title, podcast="睡眠研究所", notes="聊睡眠"):
    return {"id": episode_id, "title": title, "podcast_title": podcast,
            "podcast_image_url": None, "published_at": "2026-10-01",
            "description": notes}  # fmt: skip


def _apple(track_id, title, podcast="Sleep Lab", episode_id=None):
    return {"track_id": track_id, "collection_id": "9", "episode_id": episode_id,
            "title": title, "podcast_title": podcast, "image_url": "https://img/x.jpg",
            "published_at": "2026-09-01",
            "description": "about sleep " * 60}  # fmt: skip


def _guide(model, local=None, directory=None, searched=None):
    searched = searched if searched is not None else []

    def search_local(query):
        searched.append(("local", query))
        return (local or {}).get(query, [])

    def search_directory(query):
        searched.append(("apple", query))
        value = (directory or {}).get(query, [])
        if isinstance(value, Exception):
            raise value
        return value

    return PodcastGuideService(
        prompt_loader=get_prompt, run_ai=model,
        search_local=search_local, search_directory=search_directory,
    )  # fmt: skip


def test_a_question_unrelated_to_podcasts_is_declined_without_searching():
    model = _Model({"in_scope": False, "queries": []})
    searched: list = []
    question = AskRequest(question="帮我写一段 Python 排序代码")
    result = _guide(model, searched=searched).answer(question)
    assert result["mode"] == "out-of-scope" and result["answer"] == OUT_OF_SCOPE_ANSWER
    assert result["citations"] == [] and searched == []
    assert len(model.calls) == 1 and model.calls[0]["audit_task"] == "ask.plan"


def test_the_model_searches_titles_and_notes_then_cites_candidates():
    model = _Model({"in_scope": True, "queries": ["睡眠", "失眠", "睡眠"]})
    searched: list = []
    result = _guide(
        model,
        local={"睡眠": [_local(7, "怎样睡个好觉")], "失眠": [_local(8, "失眠自救")]},
        directory={
            "睡眠": [_apple("a1", "怎样睡个好觉", podcast="睡眠研究所"), _apple("a2", "Sleep 101")],
            "失眠": [_apple("a3", "失眠自救 Apple 版", episode_id=8)],
        },
        searched=searched,
    ).answer(AskRequest(question="最近总睡不好，有什么节目可以听？"))

    assert sorted(searched) == sorted(
        [("local", "睡眠"), ("local", "失眠"), ("apple", "睡眠"), ("apple", "失眠")]
    ), "duplicate keywords are searched once"
    # Catalog first; the Apple copy of 7 (same show and title) and of 8 (mapped) are dropped.
    assert [(item["episode_id"], item["episode_title"]) for item in result["citations"]] == [
        (7, "怎样睡个好觉"),
        (8, "失眠自救"),
        (None, "Sleep 101"),
    ]
    apple = result["citations"][2]
    assert apple["apple"]["track_id"] == "a2" and len(apple["text"]) <= 300
    answer_call = model.calls[1]
    assert answer_call["citations"] == result["citations"] and "audit_task" not in answer_call
    assert "[1] 睡眠研究所 / 怎样睡个好觉（2026-10-01）" in answer_call["user"]
    assert "[3] Sleep Lab / Sleep 101" in answer_call["user"]
    assert result["mode"] == "ai-podcast-guide" and result["answer"] == "多听几期。[2]"
    assert result["retrieval"]["queries"] == ["睡眠", "失眠"]


def test_apple_failing_still_answers_from_the_catalog():
    model = _Model({"in_scope": True, "queries": ["睡眠"]})
    result = _guide(
        model, local={"睡眠": [_local(7, "怎样睡个好觉")]}, directory={"睡眠": TimeoutError()}
    ).answer(AskRequest(question="有什么讲睡眠的节目？"))
    assert [item["episode_id"] for item in result["citations"]] == [7]
    assert result["retrieval"]["fallback"] == "directory: TimeoutError"


def test_no_candidates_still_answers_and_says_so_in_the_prompt():
    model = _Model({"in_scope": True, "queries": []}, answer="暂时没有找到合适的节目。")
    result = _guide(model).answer(AskRequest(question="冷门话题的播客？"))
    assert result["citations"] == [] and "（没有找到候选节目）" in model.calls[1]["user"]


def test_candidates_alternate_between_queries_and_stop_at_the_limit():
    local = [[_local(index, f"甲{index}") for index in range(1, 6)],
             [_local(index, f"乙{index}") for index in range(11, 16)]]  # fmt: skip
    titles = [item["episode_title"] for item in gather_candidates(local, [], limit=5)]
    assert titles == ["甲1", "乙11", "甲2", "乙12", "甲3"]


def test_a_plan_that_is_not_json_falls_back_to_searching_the_question():
    class Broken(_Model):
        def __call__(self, **kwargs):
            if kwargs.get("json_output"):
                self.calls.append(kwargs)
                raise ValueError("model did not return JSON")
            return super().__call__(**kwargs)

    model = Broken({})
    searched: list = []
    result = _guide(model, local={"睡眠节目推荐": [_local(7, "怎样睡个好觉")]},
                    searched=searched).answer(AskRequest(question="睡眠节目推荐"))  # fmt: skip
    assert ("local", "睡眠节目推荐") in searched
    assert result["retrieval"]["plan_error"] == "ValueError"
    assert result["mode"] == "ai-podcast-guide"
    assert "只回答与播客和收听有关的问题" in model.calls[1]["system"], "second scope gate"
