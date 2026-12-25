"""Evidence-derived chapter editing rules, separate from immutable v15/v1 prompts."""

from dataclasses import replace

from .knowledge import _EPISODE_KNOWLEDGE, _EPISODE_KNOWLEDGE_MAP, _EPISODE_KNOWLEDGE_REDUCE

CHAPTER_RULES = """
章节编辑契约（outline 与 mindmap 共用，不是两次独立概括）：
先在内部确定一份按音频先后排列的章节表，再由它生成两个视图。唯一章节单位是一个连续的
议题/叙事阶段，不是数字、例子、每个新闻实体、逐字稿段落、ASR 标题或处理批次。
先识别栏目转换、主持人的问题转向、论证对象/阶段改变，再决定章节边界。
短资讯把连续相关消息聚合成宽口径章节；有“资讯速览 + 专题解读”结构时保留这两个栏目，
专题的起源、历史、现状、原因、商业影响是该专题的子主题，不为了凑数另立同级章节。
纯访谈/长节目则保留实质性问题转向和完整论证阶段，不把整场访谈强压成两三章。
章节多且确有连续主题群时可以加 Part 分组，不能仅因为时长很长就固定分成四组。
章节数没有统一配额，不执行 outline 4-8 / mindmap 2-4 的独立数量要求；两者数量必须一致。
只删除没有信息的寒暄、重复口播、广告和订阅引导；嘉宾背景若解释其专业视角则可保留。

3. outline：每个真实章节一项，字段为 title、start_seconds、preview，分组时再加 group。
title 写“明确对象 + 该段核心问题/变化”，不要只写“背景/分析/总结”，也不要塞进所有例子。
preview 是这一章节的独立连贯概述：覆盖关键背景、因果/对比、代表事实与限定条件，不是
对子节点标题的串联，也不能拿该章节之外的结论来填充。中文通常 120-280 字，信息少时缩短。
start_seconds 只能选择输入 heading_timestamps、transcript_anchors 或完整 source_time_anchors 中
有内容依据的精确时间；
选章节实际开始的锚点而非预告中的首次关键词。无可靠锚点填 null，不按时长平均分配。
source_time_anchors 是服务端从逐字稿片段生成的完整非口播填充时间目录；节目说明中的时间轴可能
四舍五入，不能直接复制其中不在上述目录的时间。

4. mindmap：根为节目主题 name 和 children。无分组时 children 直接为章节节点：
每项含 kind="chapter"、name、timestamp、children。有分组时根 children 为
kind="group"、name、timestamp、children 的 Part 容器，其 children 才是章节节点。
每个 Part 仅组织相邻章节，timestamp 与首章一致；outline 的 group 原样复制 Part 的 name。
无 Part 时 outline 不加 group。按深度优先顺序取全部章节，必须与 outline 逐项对应：
chapter.name == outline.title，chapter.timestamp == outline.start_seconds，顺序和分组完全相同。
不要给同一章在两个视图起不同标题；Part 容器本身不重复作为 outline 章节。

章内用“子主题 -> 简洁事实/机制/结论”组织。子主题是该章的具体对象、阶段或解释角度；
事实叶子是能独立读懂的完整命题，保留必要主语、因果方向、数字单位及观点归属。
一个叶子只说一件事。通常每章 2-6 个子主题、每主题 1-3 个事实；证据不足时减少，
不是每枝必须一样多。简单内容可以直接为事实叶子，不强加无意义的中间层。
单主题解读优先覆盖核心问题的解释链和必要背景，不让历史轶事淹没真正的商业动因；
访谈保留观点归属、对立观点和边界，资讯保留变化及影响，不机械摘录开头第一句。
节点用概括性书面语，不写口播引子、不整段引用、不在前端截断，不以“...”或省略号结尾。
中文建议篇幅：章节标题 12-40 字，子主题 4-20 字，事实 10-36 字；复杂限定可适当超出，
不能为凑字数删掉主体/否定/不确定性。英文按语义等价控制（标题约 5-16 词，事实约 8-24 词）。
这些是编辑目标而非可推定的参考站硬上限。不要补写原稿没有的事实来达到数量或长度。
除 Part/章节外的事实节点无需 timestamp；证据引文保留在本来需要引文的字段中，
不要把长引文自动添加为思维导图的下一层。
"""

_before_chapters, _old_chapters = _EPISODE_KNOWLEDGE.system_template.split("3. outline：", 1)
_, _after_chapters = _old_chapters.split("5. keywords：", 1)

EPISODE_KNOWLEDGE_V16 = replace(
    _EPISODE_KNOWLEDGE,
    version="episode-knowledge-v16-shared-chapters",
    output_schema="episode-knowledge-output-v16",
    system_template=_before_chapters + CHAPTER_RULES + "\n5. keywords：" + _after_chapters,
    constraints=(
        *_EPISODE_KNOWLEDGE.constraints,
        "shared_chapter_identity",
        "authored_fact_leaves",
    ),
    changelog=(
        "v16: shared adaptive chapters, optional long-episode Parts and authored fact leaves."
    ),
)

EPISODE_KNOWLEDGE_MAP_V2 = replace(
    _EPISODE_KNOWLEDGE_MAP,
    version="episode-knowledge-v2-map-chapters",
    output_schema="episode-knowledge-map-output-v2",
    system_template=_EPISODE_KNOWLEDGE_MAP.system_template.replace(
        "时间点只能使用输入 section 的 start_seconds",
        "时间点只能使用当前片段 section 的 start_seconds 或 transcript_anchors 的时间",
    )
    + CHAPTER_RULES
    + """
map 特例：只提取当前片段能证明的局部章节，不宣称完成整集规划，不建立最终 Part。
片段开头/结尾可能截在同一议题中间；在 coverage 项中额外记录 narrative_topic、
boundary_before（explicit_transition/continuation/unknown）、transition_quote（原文或空串），
以便 reducer 合并跨片段的同一叙事。必须保留支持章节边界的原句和原有时间，
不得把 chunk_index/section_order 直接当章节号。别因为当前片段即将结束而捏造结论。
""",
    constraints=(
        *_EPISODE_KNOWLEDGE_MAP.constraints,
        "shared_chapter_identity",
        "chunk_boundary_is_not_chapter",
    ),
    changelog="v2: preserve narrative transitions and partial chapter continuity in bounded maps.",
)

EPISODE_KNOWLEDGE_REDUCE_V2 = replace(
    _EPISODE_KNOWLEDGE_REDUCE,
    version="episode-knowledge-v2-reduce-chapters",
    output_schema="episode-knowledge-output-v16",
    system_template=_EPISODE_KNOWLEDGE_REDUCE.system_template
    + CHAPTER_RULES
    + """
reduce 特例：先对照有序 map 的 coverage/transition_quote，把相邻且属于同一议题的
continuation 合回一章，再决定最终章节和 Part。不要把每个 map 各提两三章后直接拼接。
同一主题在后半集以新问题重访时保留新的叙事阶段，不能为合并而破坏时间顺序。
最终章节时间只沿用 map 已经给出的章节时间，禁止新增或重新估计。最终 coverage 仍按
required_sections 原顺序逐项列出；它是输入覆盖审计，不是必须展示的章节清单。
""",
    constraints=(
        *_EPISODE_KNOWLEDGE_REDUCE.constraints,
        "shared_chapter_identity",
        "chunk_boundary_is_not_chapter",
    ),
    changelog=("v2: shared editorial contract; merge cross-map continuations before publication."),
)

THREE_LEVEL_RULES = """
生产层级硬约束（必须在最终 JSON 中满足，不能用内容简单作为例外）：
1. outline 与 mindmap 先共用同一份按音频顺序排列的 chapter 表；mindmap 的 chapter.name、
timestamp、顺序和 outline.title、start_seconds 必须逐项相同。outline 只列 chapter，不把
topic 或 fact 另列为章节。
2. mindmap 根节点的 children 是 chapter，或是只用于相邻章节分组的 Part；Part 的 children
仍然只能是 chapter。每个 chapter 的 children 必须是一个或多个 named topic 对象，不能直接放
fact 字符串。每个 topic 的 children 必须是一个或多个 fact 叶子；fact 只能是完整字符串，或
不带 kind 且没有 children 的 named leaf 对象。
3. 即使一章只有一个核心对象，也必须保留 chapter -> topic -> fact 三层语义；不要为了凑数量
添加逐字稿没有的事实，也不要把同一事实拆成虚假的多个叶子。证据不足时减少 topic 或 fact
数量，但不能删除 topic 层。不要在 topic 下继续嵌套 topic，也不要让 chapter 直接挂叶子。
4. chapter 是连续叙事阶段，topic 是该章内具体对象、阶段或解释角度，fact 是可独立核对的
单一命题。短资讯、普通访谈和两三个小时的长节目都使用同一层级规则；章节/topic/fact 的
数量按真实主题自适应，不固定为两章或三章。
5. 默认前端会展开 chapter/topic、折叠 fact；因此 fact 必须承载新增信息，不能只重复 topic
标题。fact 保留原稿中的主语、因果方向、数字单位、观点归属和不确定性，禁止用常识补写。
"""

EPISODE_KNOWLEDGE_V19 = replace(
    EPISODE_KNOWLEDGE_V16,
    version="episode-knowledge-v19-three-level-chapters",
    output_schema="episode-knowledge-output-v19",
    system_template=EPISODE_KNOWLEDGE_V16.system_template + THREE_LEVEL_RULES,
    constraints=(
        *EPISODE_KNOWLEDGE_V16.constraints,
        "three_level_chapter_topic_fact",
        "fact_leaf_required",
    ),
    changelog=(
        "v19 production: enforce shared chapter -> topic -> fact hierarchy "
        "with collapsed fact leaves."
    ),
)

EPISODE_KNOWLEDGE_MAP_V3 = replace(
    EPISODE_KNOWLEDGE_MAP_V2,
    version="episode-knowledge-v3-map-three-level-chapters",
    output_schema="episode-knowledge-map-output-v3",
    system_template=EPISODE_KNOWLEDGE_MAP_V2.system_template + THREE_LEVEL_RULES,
    constraints=(
        *EPISODE_KNOWLEDGE_MAP_V2.constraints,
        "three_level_chapter_topic_fact",
        "fact_leaf_required",
    ),
    changelog="v3 production map: require partial chapters to retain topic and fact levels.",
)

EPISODE_KNOWLEDGE_REDUCE_V3 = replace(
    EPISODE_KNOWLEDGE_REDUCE_V2,
    version="episode-knowledge-v3-reduce-three-level-chapters",
    output_schema="episode-knowledge-output-v19",
    system_template=EPISODE_KNOWLEDGE_REDUCE_V2.system_template + THREE_LEVEL_RULES,
    constraints=(
        *EPISODE_KNOWLEDGE_REDUCE_V2.constraints,
        "three_level_chapter_topic_fact",
        "fact_leaf_required",
    ),
    changelog="v3 production reduce: merge map results into a strict three-level hierarchy.",
)
