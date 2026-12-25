import pytest

from podcast_news_lab.episodes.knowledge_claim_safety import validate_claim_safety


def _output(fact: str, source: str):
    evidence = {"units": [{"text": source}]}
    return {
        "mindmap": {
            "children": [{"children": [{"children": [{"name": fact,
                                                          "source_evidence": evidence}]}]}]
        },
        "qa": [], "keywords": [], "highlights": [],
    }


def test_claim_safety_preserves_supported_numeric_and_strength_terms():
    output = _output("门店从180家发展到300家", "门店网络从180家发展到了300家")
    assert validate_claim_safety(output)["mindmap"]


def test_claim_safety_accepts_common_chinese_numeral_spellings():
    output = _output(
        "利润同比下降36%，研发投入增加25%",
        "利润同比下降百分之三十六，研发投入同比增加百分之二十五",
    )
    assert validate_claim_safety(output)["mindmap"]


@pytest.mark.parametrize("fact,source", [
    ("门店翻倍扩张", "门店网络从180家发展到了300家"),
    ("垄断巨头发起投诉", "市场份额最大并向反垄断机构投诉"),
    ("增长达到100%", "增长约25%"),
])
def test_claim_safety_rejects_unsupported_strength_or_numbers(fact, source):
    with pytest.raises(ValueError):
        validate_claim_safety(_output(fact, source))


def test_claim_safety_rejects_missing_resolved_source():
    with pytest.raises(ValueError, match="no resolved source"):
        validate_claim_safety(_output("有趣的事实", ""))


def test_claim_safety_checks_summary_and_outline_surface_text():
    output = _output("有趣的事实", "原文没有强化结论")
    output["summary"] = "收入倍增"
    output["outline"] = [{"title": "业务转型", "preview": "收入翻倍"}]
    with pytest.raises(ValueError, match="summary.*倍增"):
        validate_claim_safety(output, source_text="收入增长了四倍")
    output["summary"] = "收入增长"
    with pytest.raises(ValueError, match="outline 0.*翻倍"):
        validate_claim_safety(output, source_text="收入增长了四倍")
