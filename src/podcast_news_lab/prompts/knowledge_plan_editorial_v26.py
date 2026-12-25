"""Narrative stage boundaries for long interviews."""

# ruff: noqa: E501
from dataclasses import replace

from .knowledge_plan_editorial_v25 import KNOWLEDGE_OUTLINE_V25

KNOWLEDGE_OUTLINE_V26 = replace(
    KNOWLEDGE_OUTLINE_V25,
    version="episode-chapter-outline-v26-narrative-stage-boundaries",
    input_schema="episode-content-outline-input-v26",
    output_schema="episode-content-outline-output-v26",
    system_template=KNOWLEDGE_OUTLINE_V25.system_template
    + """

【v26 叙事阶段边界复核】长访谈中，人物相同不等于问题相同。若叙事从一个公司/产品/职位/商业阶段持续转向另一个，
且后段有独立冲突、决策或结果，应建立新的chapter；不要把多个雇主、创业阶段、产品周期或战争对象塞进同一章的宽topic。
“早期经历→独立创业”“一个公司→下一个公司”“产品崛起→出售/转型”“安全产品→行业大战”这类持续转场通常是章节边界，
中间只用一两句连接的背景留在前章。章节标题直接写阶段的代表对象与核心变化，topic再拆该阶段的具体事件、机制和结果。
完成后逐章列出：中心问题、叙事阶段、代表对象、独立结果。若同一章包含两个不同雇主或两个无法互相解释的中心问题，回到原文重新分界。
""",
    constraints=(*KNOWLEDGE_OUTLINE_V25.constraints, "employer_product_stage_boundary_audit"),
    changelog="v26: separate sustained employer/product/business-stage transitions before topic compression.",
)
