"""Language-aware interview coverage built on the v24 long-form ledger."""

# ruff: noqa: E501
from dataclasses import replace

from .knowledge_plan_editorial_v24 import KNOWLEDGE_OUTLINE_V24

KNOWLEDGE_OUTLINE_V25 = replace(
    KNOWLEDGE_OUTLINE_V24,
    version="episode-chapter-outline-v25-language-aware-interview-coverage",
    input_schema="episode-content-outline-input-v25",
    output_schema="episode-content-outline-output-v25",
    system_template=KNOWLEDGE_OUTLINE_V24.system_template
    + """

【v25 英文访谈复核】先根据 transcript_language 和说话轮次判断节目形态。英文访谈不能套用中文新闻或长叙事的合并倾向：
主持人持续追问不同产品、技术机制、组织选择、竞争关系和个人经验时，每个充分展开的问题/阶段都要保留topic，即使回答者没有更换。
对约40—60分钟的英文访谈，逐章回看是否至少有约4—7个独立可回答主题；若只有2—3个，通常意味着把多个问题压成了一个宽泛topic，必须回读原文后拆开；
若原文确实围绕一个问题反复论证，才保留较少主题。章节应按中心问题或访谈阶段切换，不能按说话人切换，也不能为命中参考章数虚拆。
英文topic title通常3—8个词，focus保留对象、动作、条件和观点归属；不要把多个产品名、例子和结论串成一个长标题。完成规划后单独检查：
每个章节是否有清楚的提问/阶段，所有独立技术或商业机制是否能在topic列表中找到，提纲中压缩的内容是否仍由事实叶承载。
""",
    constraints=(
        *KNOWLEDGE_OUTLINE_V24.constraints,
        "language_aware_interview_grouping",
        "interview_question_coverage",
    ),
    changelog="v25: prevent English interview questions and mechanisms from being merged by speaker or generic stage.",
)
