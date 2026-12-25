"""Check the fast matching against the original literal membership semantics."""

import random
import re

import pytest

from podcast_news_lab.search import related


@pytest.mark.parametrize("length", [2, 3, 4, 8, 20])
def test_noise_pattern_matches_original_substring_rule(length):
    rng = random.Random(728)
    fragments = (*related._QUESTION_FRAGMENTS, *related._BROAD_TERM_FRAGMENTS)
    examples = list(related._GENERIC_TERMS) + list(fragments)
    examples += ["前缀" + fragment + "后缀" for fragment in fragments]
    examples += [
        "".join(rng.choices("播客北京大学汽车新闻制造为什么", k=length)) for _ in range(300)
    ]
    for term in examples:
        expected = term in related._GENERIC_TERMS or any(part in term for part in fragments)
        assert related._is_noise(term) == expected


@pytest.mark.parametrize("padding", [0, 26, 27, 40])
def test_description_matching_preserves_overlaps_prefixes_and_latin_tokens(padding):
    patterns = [re.compile(r"(?=([\u4e00-\u9fff]{" + str(size) + r"}))") for size in (2, 3)]
    cjk = {"北京", "京大", "大学", "北京大", "京大学", "未出现"}
    cjk.update(chr(0x6000 + index) * 2 for index in range(padding))
    assert related._description_hits(
        "北京大学 openaix apix openai api", {"openai", "api", "open"}, cjk, patterns
    ) == {"北京", "京大", "大学", "北京大", "京大学", "openai", "api"}


def test_description_matching_equals_literal_scans_over_mixed_text():
    rng = random.Random(792)
    patterns = [re.compile(r"(?=([\u4e00-\u9fff]{" + str(size) + r"}))") for size in (2, 3)]
    alphabet = "北京大学汽车播客制造新天地甲乙丙丁"
    vocabulary = {"".join(rng.choices(alphabet, k=rng.choice([2, 3]))) for _ in range(1000)}
    latin = {"api", "openai", "gpt-5", "abc.xyz"}
    for _ in range(50):
        text = "".join(rng.choices(alphabet + " ，。\n abc012", k=2000)) + " api openaix"
        tokens = set(re.findall(r"[A-Za-z][A-Za-z0-9.+-]{2,30}", text))
        expected = (latin & tokens) | {term for term in vocabulary if term in text}
        assert related._description_hits(text, latin, vocabulary, patterns) == expected


def test_latin_only_target_does_not_match_cjk():
    assert related._description_hits("北京大学 api", {"api"}, set(), []) == {"api"}


def test_ranking_scores_and_order_match_literal_scanning(monkeypatch):
    rng = random.Random(4419)
    alphabet = "北京大学汽车播客天地甲乙丙丁"
    target = dict(id=1, podcast_id=1, title=alphabet, description=alphabet * 10)
    candidates = [
        dict(
            id=index,
            podcast_id=index % 3,
            title="".join(rng.choices(alphabet, k=20)),
            description="".join(rng.choices(alphabet + " ，。abc", k=600)),
        )
        for index in range(2, 80)
    ]
    actual = related.rank_related_episodes(target, candidates, limit=30)

    def literal(description, latin_terms, cjk_terms, _patterns):
        tokens = set(re.findall(r"[A-Za-z][A-Za-z0-9.+-]{2,30}", description))
        return (latin_terms & tokens) | {term for term in cjk_terms if term in description}

    monkeypatch.setattr(related, "_description_hits", literal)
    assert actual == related.rank_related_episodes(target, candidates, limit=30)
