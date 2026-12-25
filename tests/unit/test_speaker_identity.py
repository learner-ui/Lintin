from __future__ import annotations

from copy import deepcopy

import pytest

from podcast_news_lab.episodes.speaker_identity import resolve_speaker_names


def test_speaker_names_follow_introductions_not_credit_order() -> None:
    sentences = [
        {"speaker": "A", "text": "大家好，我是徐涛。"},
        {"speaker": "B", "text": "我是王宏锐，我现在在 WFP 工作。"},
    ]
    original = deepcopy(sentences)
    result = resolve_speaker_names(
        sentences, "<p>本期人物</p><p>王宏锐，国际机构工作人员</p><p>徐涛，记者</p>"
    )
    assert {key: person["display_name"] for key, person in result.items()} == {
        "A": "徐涛",
        "B": "王宏锐",
    }
    assert result["A"]["source"] == "self_introduction_and_credits"
    assert "我是徐涛" in result["A"]["evidence"]
    assert sentences == original


def test_single_host_credit_can_supply_spelling_without_rewriting_asr() -> None:
    sentences = [{"speaker": "A", "text": "我是来自声动活泼的梦一。"}]
    result = resolve_speaker_names(
        sentences, "<p><strong>主播</strong></p><p>Mengyi</p><p>幕后制作</p><p>剪辑员</p>"
    )
    assert result["A"]["display_name"] == "Mengyi"
    assert result["A"]["source"] == "single_host_credit"
    assert sentences[0]["text"].endswith("梦一。")


@pytest.mark.parametrize(
    "description",
    [
        "主播：刘飞、潇磊",
        "主播：刘飞，潇磊",
        "Host: Alice, Bob",
        "主播：刘飞\n嘉宾：徐涛",
        "这期节目由刘飞和潇磊讨论。",
        "",
    ],
)
def test_ambiguous_or_uncredited_voice_stays_anonymous(description: str) -> None:
    assert resolve_speaker_names([{"speaker": "A", "text": "开始今天的讨论。"}], description) == {}


def test_merged_voices_with_conflicting_introductions_stay_anonymous() -> None:
    assert (
        resolve_speaker_names(
            [
                {"speaker": "A", "text": "我是徐涛。"},
                {"speaker": "A", "text": "我是刘飞。"},
            ],
            "主播：徐涛\n嘉宾：刘飞",
        )
        == {}
    )


def test_mentions_and_quoted_introductions_do_not_identify_a_speaker() -> None:
    assert (
        resolve_speaker_names(
            [
                {"speaker": "A", "text": "我是徐涛的同事。她说：‘我是徐涛。’"},
                {"speaker": "B", "text": "欢迎徐涛。"},
            ],
            "嘉宾：徐涛",
        )
        == {}
    )


def test_existing_diarization_name_wins_and_unknown_is_not_inferred() -> None:
    result = resolve_speaker_names(
        [{"speaker": "A", "text": "我是徐涛。"}, {"speaker": "unknown", "text": "我是徐涛。"}],
        "主播：徐涛",
        {"speakers": [{"speaker_id": "A", "display_name": "刘飞"}]},
    )
    assert result == {"A": {"display_name": "刘飞", "source": "diarization", "evidence": "刘飞"}}
    assert resolve_speaker_names([{"speaker": None, "text": "我是徐涛。"}], "主播：徐涛") == {}


def test_english_intro_and_unresolved_second_speaker() -> None:
    result = resolve_speaker_names(
        [
            {"speaker": "speaker_0", "text": "I'm Matthew Berman. Welcome."},
            {"speaker": "speaker_1", "text": "Thanks for having me."},
        ],
        "Guests: Tibo / Matthew Berman",
    )
    assert set(result) == {"speaker_0"}
    assert result["speaker_0"]["display_name"] == "Matthew Berman"
