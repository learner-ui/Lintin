"""Long-form substantive topic coverage on top of the v23 editorial planner."""

# ruff: noqa: E501
from dataclasses import replace

from .knowledge_plan_editorial_v23 import KNOWLEDGE_OUTLINE_V23

KNOWLEDGE_OUTLINE_V24 = replace(
    KNOWLEDGE_OUTLINE_V23,
    version="episode-chapter-outline-v24-long-form-topic-coverage",
    input_schema="episode-content-outline-input-v24",
    output_schema="episode-content-outline-output-v24",
    system_template=KNOWLEDGE_OUTLINE_V23.system_template
    + """

【v24 长节目覆盖账本】长访谈或叙事节目不能因为同一位嘉宾/公司贯穿全期，就把连续经历压成少数宽主题。
逐章核对独立人物、事件、阶段、冲突、决策与结果：它们只要被持续展开并带来新信息，就各自保留topic；
同一阶段中的背景、原因、案例和结果可放在该topic的focus和事实中。约1小时以上的章节通常需要4—7个
可回答主题，2小时以上的叙事章节通常需要5—7个；这是检查遗漏的密度信号，不是删内容凑数的上限。
若一章少于3个主题，除非正文确实是单一问题，否则回看是否把多个独立阶段合并；若超过7个，只有明确
的连续新闻或多个独立对象才保留。不要把跨段重复的嘉宾背景重新建主题，也不要把片尾告别当作主题。
先完成覆盖账本再压缩title/focus：每个主题写清“谁/什么 + 发生了什么 + 为什么值得保留”，随后才把title压成
约8—14字（英文3—8词）。title短不代表focus短；禁止用“发展历程”“相关经历”“多重挑战”替代被删掉的对象。
""",
    constraints=(
        *KNOWLEDGE_OUTLINE_V23.constraints,
        "long_form_topic_coverage_ledger",
        "independent_stage_before_compression",
    ),
    changelog="v24: preserve independently developed people/events/stages in long-form chapters before label compression.",
)
