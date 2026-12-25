"""Field-level coverage review layered on the stable v54 renderer."""

# ruff: noqa: E501
from dataclasses import replace

from .knowledge_output_design_v54 import KNOWLEDGE_OUTPUT_DESIGN_V54

KNOWLEDGE_OUTPUT_DESIGN_V55 = replace(
    KNOWLEDGE_OUTPUT_DESIGN_V54,
    version="episode-knowledge-v55-field-coverage-review",
    input_schema="episode-knowledge-complete-support-excerpts-v4",
    output_schema="episode-knowledge-complete-support-excerpts-v4",
    system_template=KNOWLEDGE_OUTPUT_DESIGN_V54.system_template
    + """

【v55 七类字段覆盖复核】共享章节和主题已经锁定；现在分别做一次字段取舍审计，不重新规划章节。
先列出每个章节的中心对象/问题，再逐类检查是否有重要内容只在某一字段出现而在其他合适字段完全缺席。
summary至少要让读者知道整集主问题及每个实质性主段落的核心变化；次要段落若有独立结论可用一句带过，不能只剩专题。
takeaways挑跨主题可记忆判断，但不能把所有新闻逐条复述；确认每个有独立影响或机制的主要章节都有机会贡献一条，不用每章硬凑。
qa优先覆盖听众会追问的原因、机制、差异和后果；在不增加空泛问题的前提下，避免所有问题集中在同一章节，重要章节若有独立问题应至少出现一次。
keywords先选理解节目不可缺少的术语/实体；若某个主要章节引入了新的关键概念且原文有充分解释，应考虑收录，不能只从开头或单一专题取词。
highlights在信息量足够时分布到主要章节或叙事阶段，优先可脱离上下文阅读的鲜明判断；不要连续从同一段落取满所有名额，也不要为了分布选择平庸句。
完成复核后仍以信息价值为准：没有独立信息就不填充，来源不足就省略；该复核不改变锁定主题、事实数量、证据范围或任何来源协议。
""",
    constraints=(*KNOWLEDGE_OUTPUT_DESIGN_V54.constraints,
                 "field_level_cross_chapter_coverage", "no_empty_field_padding"),
    changelog="v55: audit cross-chapter coverage independently for summary, QA, keywords and highlights.",
)
