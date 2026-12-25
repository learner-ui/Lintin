# ruff: noqa: E501
"""A bounded v23 planner revision focused on substantive topic coverage."""

from dataclasses import replace

from .knowledge_plan import KNOWLEDGE_OUTLINE_V22

KNOWLEDGE_OUTLINE_V23 = replace(
    KNOWLEDGE_OUTLINE_V22,
    version="episode-chapter-outline-v23-substantive-topic-coverage",
    input_schema="episode-content-outline-input-v23",
    output_schema="episode-content-outline-output-v23",
    system_template=KNOWLEDGE_OUTLINE_V22.system_template
    + """

【v23 实质对象覆盖复核】短资讯章内如果先提出一个可比较的现状，再分别解释双方路径，现状本身必须保留为独立 topic。
例如“甲有多少/乙有多少、甲进入哪些地区/乙只进入哪里、甲计划扩张/乙受限”是两个主体各自的可记忆事实，不能合并成一个“规模对比”topic。
共同原因（菜单、供应链、历史）再作为同章的后续 topic；不要把现状删掉或让一个原因 topic 同时代替双方主体。
当同一章已经有4个主题且正文还持续介绍另一个独立主体、阶段或结果时，先补充该主题，再检查是否有真正重复的主题可以合并。
主题标题只写短导航标签，优先约8—14个中文字符或3—8个英文词；实体、核心变化与必要否定保留，解释、数字和因果链留在focus与展开事实。
章节标题优先用共同问题加一个代表性对象，目标约14—24个中文字符；不要列出四个以上并列公司，也不要用“全球动态”“多重根源”等空泛前缀遮盖章节内容。
""",
    constraints=(
        *KNOWLEDGE_OUTLINE_V22.constraints,
        "substantive_entity_separation",
        "short_navigation_title_edit",
    ),
    changelog="v23: preserve independently reported comparison subjects before grouping shared causes; compact labels separately.",
)
