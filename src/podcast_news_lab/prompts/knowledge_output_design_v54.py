"""Balanced fact density between the v52 and v53 renderer extremes."""

# ruff: noqa: E501
from dataclasses import replace

from .knowledge_output_design import KNOWLEDGE_OUTPUT_DESIGN_V52

KNOWLEDGE_OUTPUT_DESIGN_V54 = replace(
    KNOWLEDGE_OUTPUT_DESIGN_V52,
    version="episode-knowledge-v54-balanced-fact-density",
    input_schema="episode-knowledge-complete-support-excerpts-v3",
    output_schema="episode-knowledge-complete-support-excerpts-v3",
    system_template=KNOWLEDGE_OUTPUT_DESIGN_V52.system_template
    + """

【v54 平衡事实密度】每个充分展开的topic至少保留一条事实；有两个彼此独立的动作、结果、阶段或数字时保留第二条。
第二条不是把同一结论换句式，也不是因为来源片段多就自动添加。长中文参考的常见密度约为每主题1—2条，目标是保留约一半至三分之二主题的第二条，
但这只是回看提示，不是硬配额：先按原文判断独立性。合并时把同一因果链的背景、例子、数字和解释写进一条短事实，不能丢掉它们的限定或来源。
若一个topic有连续历史阶段、先后决策或互相对比的两项结果，优先用两条短事实分别表达；若只有一个中心结论，即使有多个来源也只写一条。
完成所有topic后检查事实总量是否明显少于topic数或明显接近两倍；两种极端都要回读原文修正，不能靠删除有效事实或复制句子达到范围。
""",
    constraints=(*KNOWLEDGE_OUTPUT_DESIGN_V52.constraints,
                 "balanced_one_or_two_fact_density", "independent_second_fact_audit"),
    changelog="v54: balance one-or-two fact leaves with an independent-result audit.",
)
