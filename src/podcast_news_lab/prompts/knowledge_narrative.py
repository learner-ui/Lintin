"""Candidate refinement from multi-duration, audited knowledge evaluations."""

from dataclasses import replace

from .knowledge_editorial import EPISODE_KNOWLEDGE_V16

NARRATIVE_RULES = """
章节与节点的最终编辑检查（只约束 outline/mindmap，不改变 summary 的文体）：
1. 忠于音频的叙述顺序。不要用事后按年代重排的人物传记、公司沿革或商业分析框架代替
主持人实际的讲述。一个插叙若持续展开独立主题、介绍多项事实和因果链，应拥有自己的章节；
反过来，同一叙述段中的多项投资、人物例子或原因仍作为该章子主题，不按实体拆章。
2. 删除纯促销口号、购买链接、重复致谢；但独立展开的赞助产品介绍、功能讲解或使用场景
也是音频中的实质内容，应在章节中客观概括，保持独立，不把宣传判断当事实或放入主摘要。
因此先前笼统的“删除广告”不适用于这种包含实际信息的连续讲解。
3. 导图应让读者回忆节目讲过什么，不是再写一篇论证文章。保留章内先后展开的背景、历史、
对象与现状，再到动因/结果；不能只因为节目标题问“为什么”就把全部子主题改造成原因列表。
4. 子主题不是一个空壳容器：不要在所有章节下机械放两个大筐，再各塞四五条跨主题事实。
根据本段实际话题组织多个明确子主题，每个叶子仅保留一个可独立核对的事实。
中文叶子以约10-28字为优先目标，通常不超过36字；过长时先去重复背景和修饰，确为两个
事实时拆开。只有保留必要归属、否定或量词时才略超出。不要把摘要中的整句复制到叶子。
5. 章节标题选择中心对象/问题，不枚举该章所有企业或产品。避免“商业科技动态：”“轻解读：”
等口播分类前缀和“破局点/深度解析/绝对垄断”等无来源评价；中文通常12-28字，必要时可更长。
6. 每个数字先核对主体、指标、单位、期间与口径。尤其“每家/合计/平均”“收入/利润/利润率”
不能互换，“可能接近/预计/约/超过”不能丢失。不确定时保留原限定或省略数字，不能改写成
更强的结论。对人物的争议、评价和行业地位保持原有归属，不把主持人的判断断言为事实。
7. 时间必须逐字复制 heading_timestamps/transcript_anchors 的数值（含小数），不得取整，
不得从 show_notes 的时间表搬运，也不得按篇幅猜测。若匹配不到该章真正开始的源锚点，
两个视图都填 null；没有给出任何锚点时，所有章节时间都必须是 null。
输出前对照全文的开头、中段和末段复核：有无丢失独立长插叙、有无提前使用后段结论、
有无把首播预告误当正文开始；最后检查两个视图确实来自同一份章节表。
"""

EPISODE_KNOWLEDGE_V17 = replace(
    EPISODE_KNOWLEDGE_V16,
    version="episode-knowledge-v17-narrative-density",
    output_schema="episode-knowledge-output-v17",
    system_template=EPISODE_KNOWLEDGE_V16.system_template + NARRATIVE_RULES,
    changelog=(
        "v17 candidate: narrative order, substantive segments, compact atomic facts and qualifiers."
    ),
)

EPISODE_KNOWLEDGE_V18 = replace(
    EPISODE_KNOWLEDGE_V17,
    version="episode-knowledge-v18-column-hierarchy",
    output_schema="episode-knowledge-output-v18",
    system_template=EPISODE_KNOWLEDGE_V17.system_template
    + """
层级裁决顺序（当上一段的叙述细分与栏目完整性冲突时，以下顺序优先）：
先找完整栏目或中心问题，再在其内部列出子主题，最后选择事实叶。
“接下来解释原因”“回顾历史”“目前状况”只改变解读角度，没有更换中心问题，不能升级成
新章节。短节目的一个专题无论先讲历史还是后讲商业原因，都保持为一个连续的专题章。
只有实际换了栏目、中心对象或独立叙事，才建立新的章；长篇独立插叙不受短专题规则压缩。
对于约二十分钟以内的纯资讯合集，不用行业分类制造很多小章；相邻的餐饮、商品、硬件、
科技等消息可以共用宽口径章。通常少量宽主题（约1-3章）就够；每章用消息对象作为子主题，
一个对象的业绩和应对措施作为其叶子。这个范围不是配额，真正独立的长栏目仍按证据保留。
避免只容纳一条短新闻的章，也避免按音频长度一刀切。分章前检查连续消息之间能否归到
一个中心标题；若能就合并，标题只选择其共同变化或重要对象，不罗列全部名词。
章内每个子主题应足够具体以承载1-3条事实；4条以上若涉及不同对象/时期/机制，拆成
相邻子主题，而不是提升为新章节。最终不能由树深或节点长度反向决定章数。
""",
    changelog="v18 candidate: column precedence and broad contiguous short-news chapters.",
)
