import pytest

from experiments.knowledge_reference_lab.summary_spine_lab import (
    validate_summary_plan,
    validate_summary_render_output,
)


def _plan():
    return {
        "summary_mode": "daily_digest",
        "thesis": "多类市场变化共同反映消费策略调整",
        "units": [
            {"order": 1, "role": "lead", "point": "硬件产品扩展", "priority": "must"},
            {"order": 2, "role": "change", "point": "零售渠道调整", "priority": "must"},
            {"order": 3, "role": "closing", "point": "共同影响", "priority": "optional"},
        ],
        "omit": ["寒暄"],
    }


def test_summary_plan_normalizes_whitespace_and_order():
    plan = validate_summary_plan(_plan())
    assert plan["units"][0]["order"] == 1
    assert plan["omit"] == ["寒暄"]


@pytest.mark.parametrize(
    "mutate",
    [
        lambda value: value["units"].pop(),
        lambda value: value["units"][0].update(order=2),
        lambda value: value["units"][0].update(priority="maybe"),
        lambda value: value.update(summary_mode="unknown"),
    ],
)
def test_summary_plan_rejects_invalid_contract(mutate):
    value = _plan()
    mutate(value)
    with pytest.raises(ValueError):
        validate_summary_plan(value)


def test_summary_render_bounds_follow_the_declared_mode():
    text = "。".join(["第一句", "第二句", "第三句", "第四句", "第五句"]) + "。"
    assert validate_summary_render_output(
        {"summary": text + "补充" * 115},
        {"summary_mode": "single_thesis", "language": "zh"},
    )


def test_summary_render_rejects_overlong_narrative():
    text = "。".join(["第一句", "第二句", "第三句", "第四句", "第五句"]) + "。"
    with pytest.raises(ValueError, match="Chinese characters"):
        validate_summary_render_output(
            {"summary": text + "补充" * 200},
            {"summary_mode": "narrative_history", "language": "zh"},
        )


def test_calibrated_summary_render_uses_tighter_english_bound():
    text = "One two three four five six seven eight nine ten. " * 15
    with pytest.raises(ValueError, match="115-140"):
        validate_summary_render_output(
            {"summary": text.strip()},
            {"summary_mode": "english_interview", "language": "en"},
            calibrated=True,
        )
