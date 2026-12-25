"""Ledger-aware renderer that keeps topic coverage separate from prose density."""

# ruff: noqa: E501
from dataclasses import replace

from .knowledge_output_design_v54 import KNOWLEDGE_OUTPUT_DESIGN_V54

KNOWLEDGE_OUTPUT_DESIGN_V56 = replace(
    KNOWLEDGE_OUTPUT_DESIGN_V54,
    version="episode-knowledge-v56-ledger-aware-rendering",
    input_schema="episode-knowledge-complete-support-excerpts-v5",
    output_schema="episode-knowledge-complete-support-excerpts-v5",
    system_template=KNOWLEDGE_OUTPUT_DESIGN_V54.system_template
    + """

【v56 主题账本消费】输入中的 topic_coverage_ledger 是服务器锁定的主题清单，不是可忽略的参考说明。
逐项读取 ledger 的 chapter_index、topic_index、title、focus、source_segment_ids 和 source_character_count，
输出 mindmap 时必须为每一个 ledger topic 返回对应的一组事实叶；不能因为事实之间相似、章节很长或想控制总字数而漏掉 topic。
事实叶默认一条；只有 ledger 的 source span 中存在第二个独立动作/结果/阶段时才保留第二条。合并事实时保留完整依据和限定词，
但不要把两个不同结论压成一条含糊长句。完成 mindmap 后反向检查 ledger topic 数与输出 topic 数逐项一致，标题身份由服务端锁定。
summary、takeaways、qa、keywords、highlights 仍按各自职责选择，不需要覆盖每个 topic；但它们可以从 ledger 指向的原文中选取，
不能引用没有 topic 归属的来源。不要把 ledger、source_segment_ids 或“证据单元”等协议术语写进可读字段。
""",
    constraints=(*KNOWLEDGE_OUTPUT_DESIGN_V54.constraints,
                 "ledger_topic_identity_consumption", "ledger_topic_to_fact_coverage"),
    changelog="v56: explicitly consume the server-owned topic ledger before independent field rendering.",
)
