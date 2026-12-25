"""Historical source-locked expansion templates, separate from chapter planning."""

from dataclasses import replace

from .knowledge_editorial import EPISODE_KNOWLEDGE_V16

KNOWLEDGE_PLANNED_V19 = replace(
    EPISODE_KNOWLEDGE_V16,
    version="episode-knowledge-v19-locked-plan",
    system_template=EPISODE_KNOWLEDGE_V16.system_template
    + """
本次章节已由独立编辑阶段冻结。locked_chapter_plan 优先于任何重新聚类或删减章节的要求。
outline 逐项复制 plan 的 title/start_seconds；mindmap 每章 name/timestamp 原样复制，
章内直接子节点的 name 严格对应 topics，不能增删、拆分、合并或改名。只为这些子主题
填写有来源的事实叶，通常每主题1-3条。即使章为赞助产品介绍，也必须客观保留而不能删除。
preview 展开该章；summary/takeaways 仍独立凝练主内容，不需要把赞助内容写进 summary。
叶子优先10-28字、通常不超过36字，一条只说一个事实，不照抄长句。必要限定不能省略：
每家/合计/平均、收入/利润/利润率、已发生/计划/可能必须保留。过长先删修饰和重复背景。
节目中的人物评价或指控保持归属。不要把先后关系增强为因果，不要自动纠正成外部常识。
""",
    user_template=EPISODE_KNOWLEDGE_V16.user_template
    + "\n<locked_chapter_plan>\n{chapter_plan_json}\n</locked_chapter_plan>",
    changelog="v19 experimental: validated chapter plan followed by source-grounded expansion.",
)


KNOWLEDGE_PLANNED_V20 = replace(
    EPISODE_KNOWLEDGE_V16,
    version="episode-knowledge-v20-outline-first",
    output_schema="episode-knowledge-output-v20",
    system_template=EPISODE_KNOWLEDGE_V16.system_template
    + """
本次 locked_content_outline 是已经确定的、要直接展示给用户的内容提纲，也是本次导图的唯一章节真相。
不得重新聚类、删减、拆分、合并、改名、改顺序或改变章节/主题时间。
outline 必须逐项复制 locked_content_outline.outline 的 title、start_seconds、preview 及 group。
mindmap 的根节点保留节目主题；每个章节节点严格对应一个 outline 项，每个章节的直接子节点必须严格按
该项 topics 的顺序逐项复制 title，不能漏掉任何主题，也不能增加计划中没有的主题。topic.focus 只用于
理解该主题应覆盖的来源范围，不直接输出为节点标题。
随后只为每个计划主题填写逐字稿支持的事实叶，每个主题至少一个、通常1-3个；事实不足时可以只写一个，
但不能让主题成为没有事实的空壳。事实叶必须保留主体、否定、因果方向、数字单位、统计口径、说话人归属
及可能/计划/预计等限定，不要用常识补齐。章节 preview 不得被第二阶段改写，summary/takeaways/keywords/
highlights/qa 可以独立生成，但不能反过来改变 locked_content_outline 或导图章节。
""",
    user_template=EPISODE_KNOWLEDGE_V16.user_template
    + "\n<locked_content_outline>\n{chapter_plan_json}\n</locked_content_outline>",
    constraints=(
        *EPISODE_KNOWLEDGE_V16.constraints,
        "visible_outline_is_canonical",
        "mindmap_derives_from_outline",
        "every_planned_topic_has_fact",
    ),
    changelog="v20 experimental: visible outline first, then source-grounded mindmap facts.",
)


KNOWLEDGE_PLANNED_V21 = replace(
    KNOWLEDGE_PLANNED_V20,
    version="episode-knowledge-v21-source-evidence",
    output_schema="episode-knowledge-output-v21",
    system_template=KNOWLEDGE_PLANNED_V20.system_template
    + """
本版本的 locked_content_outline 还包含 source_segment_id、boundary_evidence 以及每个主题的
source_segment_ids。outline 必须逐项复制这些来源字段；mindmap 的章节必须保留同一
source_segment_id，每个主题节点必须保留完全相同的 source_segment_ids。不得替换为时间猜测或
相似标题匹配。

每个事实叶必须是对象而不是字符串，包含 name 和 source_segment_ids；source_segment_ids 必须是
其所属主题 source_segment_ids 的非空子集。事实只能写这些片段能够证明的内容，必须保留主体、否定、
因果方向、数字单位、统计口径、说话人归属以及可能/计划/预计等限定词；不要把事实写得比来源更强，
不要用相邻主题或模型常识补齐。source_segment_ids 是内部审计字段，前端只显示 name，不要把它
渲染为额外节点或可见文本。
""",
    constraints=(
        *KNOWLEDGE_PLANNED_V20.constraints,
        "source_segment_provenance",
        "fact_source_subset",
        "qualifier_preservation",
    ),
    changelog=(
        "v21 experimental: lock chapter boundaries to source fragments and require "
        "provenance on facts."
    ),
)


KNOWLEDGE_PLANNED_V22 = replace(
    KNOWLEDGE_PLANNED_V21,
    version="episode-knowledge-v22-source-evidence-coverage",
    output_schema="episode-knowledge-output-v22",
    system_template=KNOWLEDGE_PLANNED_V21.system_template
    + """
覆盖复核：生成前先逐项核对 locked_content_outline 的全部章节和 topics；每个 topic 必须至少有一个
事实叶，不能为了压缩节点数而删除来源已锁定的 topic。相邻但不同的来源对象必须保持为不同 topic；
只有重复、纯过渡或没有可证明信息的内容才可合并。最终 mindmap 的事实叶总量和主题覆盖应不低于
locked_content_outline 的要求，但不能使用外部知识填充。
""",
    changelog=(
        "v22: preserve every source-backed outline topic during evidence-locked expansion."
    ),
)


KNOWLEDGE_PLANNED_V23 = replace(
    KNOWLEDGE_PLANNED_V22,
    version="episode-knowledge-v23-source-evidence-coverage-schema",
    output_schema="episode-knowledge-output-v23",
    system_template=KNOWLEDGE_PLANNED_V22.system_template
    + """
【v23 输出 schema 覆盖】上文旧版通用 mindmap 字段说明不能覆盖本条。最终 JSON 必须保留以下内部字段，
即使它们不会显示在前端：outline 每项必须有 source_segment_id、boundary_evidence、topics；每个
outline topic 必须有 source_segment_ids；mindmap 的每个 chapter 必须有 source_segment_id、
boundary_evidence，topic 必须有 source_segment_ids；每个 fact 必须是对象，包含 name 和
source_segment_ids。任何一个字段缺失都属于 schema 失败，不要用“字段越少越简洁”省略来源字段。
只复制 locked_content_outline 已给出的来源 ID，不要创造新的 ID；事实来源必须是其主题来源的子集。
""",
    changelog=(
        "v23: explicitly override legacy output instructions and require serialized "
        "provenance fields."
    ),
)


KNOWLEDGE_PLANNED_V24 = replace(
    KNOWLEDGE_PLANNED_V23,
    version="episode-knowledge-v24-source-evidence-coverage-schema",
    output_schema="episode-knowledge-output-v24",
    system_template=KNOWLEDGE_PLANNED_V23.system_template
    + """
在最终输出前再次检查：不得把两个独立动作或指标压在同一 topic 名称中；locked_content_outline 中
已经拆开的 topics 必须全部保留，每个分别至少有一个事实叶。不要为了减少导图视觉长度而合并 topic。
""",
    changelog=(
        "v24: preserve independently developed actions as separate source-locked topics."
    ),
)


KNOWLEDGE_PLANNED_V25 = replace(
    KNOWLEDGE_PLANNED_V24,
    version="episode-knowledge-v25-source-evidence-atomic-units",
    output_schema="episode-knowledge-output-v25",
    system_template=KNOWLEDGE_PLANNED_V24.system_template
    + """
原子主题是不可删减的锁定单位：第二阶段必须为 outline 中每一个由标题句或独立论证阶段确定的 topic
保留直接子节点，并至少生成一条事实叶。即使两个 topics 的主体相同，也不能合并；事实叶可以分别覆盖
同一主体的不同变化，但不得把两个 topic 的标题或来源重新聚类。最终检查 mindmap 的 topics 数量必须
逐章等于 locked_content_outline，且每个 topic 都有自己的来源片段和事实叶。
事实叶的 source_segment_ids 可以引用该 topic 已锁定来源片段首尾之间、逐字稿中连续且直接支持该事实的
中间片段；不得跨越相邻 topic 的边界，也不得引用章节或整集其它位置的片段。来源 ID 只服务于审计，
不得因为规划阶段没有枚举某个连续中间片段而漏掉事实。
""",
    changelog=(
        "v25: carry atomic headline/argument units through source-locked mindmap expansion."
    ),
)


KNOWLEDGE_PLANNED_V26 = replace(
    KNOWLEDGE_PLANNED_V25,
    version="episode-knowledge-v26-source-catalog",
    output_schema="episode-knowledge-output-v26",
    system_template=KNOWLEDGE_PLANNED_V25.system_template
    + """
来源目录完整性：规划阶段提供的 segment_id 是完整 timed source catalog 中的稳定 ID，不要因为
某个片段在校订稿中的措辞或标点不同而丢弃它。boundary_evidence 可以逐字复制该 ID 项的 text
或 source_text，必须保持连续且不少于 8 个非空白字符。事实只引用所属 topic 的直接来源；source
字段是内部审计字段，不要在输出中重复整段来源摘录。

输出完整性：最终只返回一个完整 JSON 对象，不要 Markdown 围栏、解释文字或尾随对象。生成前检查
所有字符串已正确转义、所有数组和对象都已闭合；如果无法完成完整结构，返回失败而不是截断或猜测。
""",
    constraints=(
        *KNOWLEDGE_PLANNED_V25.constraints,
        "complete_source_catalog",
        "strict_complete_json",
    ),
    changelog=(
        "v26: pair complete source-catalog evidence with compact, complete JSON expansion output."
    ),
)


KNOWLEDGE_PLANNED_V27 = replace(
    KNOWLEDGE_PLANNED_V26,
    version="episode-knowledge-v27-deterministic-assembly",
    output_schema="episode-knowledge-output-v27",
    system_template=KNOWLEDGE_PLANNED_V26.system_template
    + """
【v27 结构组装覆盖】服务端会按照 locked_content_outline 确定性组装章节、主题标题、时间、来源 ID
和 outline；你只负责为每个已锁定的主题填写事实。按章节和主题的原顺序各返回一个 block，不能
增删、合并或交换 block。主题节点的字段名必须是 name（不是 title），事实必须是带 name 和
source_segment_ids 的对象且不能再有 children。可按下列最小结构理解输出：
mindmap.children[].children[] = {
  "name": "locked topic title",
  "source_segment_ids": ["locked source id"],
  "children": [{"name": "one source-grounded fact", "source_segment_ids": ["source id"]}]
}
不要把 outline 的 title 字段直接当作 mindmap 节点字段；不要在 facts 中输出未提供的来源 ID。
结构块数量或事实来源无法完成时返回完整 JSON 但让校验失败，不要截断、猜测或用空事实占位。
""",
    constraints=(
        *KNOWLEDGE_PLANNED_V26.constraints,
        "server_assembled_identity",
        "positional_topic_blocks",
        "mindmap_topic_name_field",
    ),
    changelog=(
        "v27: assemble locked outline identity in code and leave the model to author fact leaves."
    ),
)


KNOWLEDGE_PLANNED_V28 = replace(
    KNOWLEDGE_PLANNED_V27,
    version="episode-knowledge-v28-compact-source-ranges",
    output_schema="episode-knowledge-output-v28",
    system_template=KNOWLEDGE_PLANNED_V27.system_template
    + """
【v28 紧凑来源与索引覆盖】locked_content_outline 已由第一阶段生成并由服务端冻结。服务端会按
它确定性组装最终 outline、章节标题/时间/来源和每个 topic 标题/来源范围；你只负责填写事实叶。
最终 mindmap 的章节和 topic 必须按 locked_content_outline 的原顺序返回，不能增删、合并或交换。

为让服务端检测交换：每个章节对象必须带从 0 开始的 chapter_index，每个章节的每个 topic
对象必须带从 0 开始、在该章内计数的 topic_index。索引只是结构校验字段，不会展示给用户。
章节节点字段使用 name、children；topic 节点字段使用 name、children。outline 可以返回空数组，
因为服务端会从 locked_content_outline 复制；其它八个顶层字段仍必须完整存在。

事实叶必须是对象，至少包含 name，并且只能包含 source_segment_ids 或 source_segment_id
（二选一）；需要连续来源时可加 source_segment_range，格式与 locked_content_outline 相同。
source_segment_ids 最多 12 个，优先列少量代表性 ID；不要把连续 range 展开成完整数组。
事实来源（包括 range 展开的所有片段）必须属于该 topic 锁定来源范围；不能引用相邻 topic、
章节之外或目录不存在的片段。服务端会归一化单数 ID、展开范围并保留紧凑表示。

事实必须是终端叶对象，不能包含 children；每个已锁定 topic 至少返回一个有来源的事实。不要
输出新的章节或 topic，不要把 topic 标题改写成 title 字段，不要用空对象或无来源文本占位。
如果某字段无法完成，返回完整 JSON 让校验明确失败，不要截断、猜测或用 Markdown 包裹。
""",
    constraints=(
        *KNOWLEDGE_PLANNED_V27.constraints,
        "compact_fact_source_references",
        "indexed_positional_blocks",
        "strict_fact_leaf_objects",
    ),
    changelog=(
        "v28: compact source ranges, indexed expansion blocks and normalized fact provenance."
    ),
)


KNOWLEDGE_PLANNED_V29 = replace(
    KNOWLEDGE_PLANNED_V28,
    version="episode-knowledge-v29-ordered-source-boundaries",
    output_schema="episode-knowledge-output-v29",
    system_template=KNOWLEDGE_PLANNED_V28.system_template
    + """
【v29 有序来源覆盖】locked_content_outline 中的 topic source_segment_range 已由服务端根据有序起点
确定，
不是让你重新选择或改写的字段。最终仍须按原顺序返回每一个 chapter/topic block，并用正确的
chapter_index/topic_index 标识位置。你只为这些锁定主题填写事实叶；事实来源必须属于该主题的服务端
区间。事实可以使用少量 source_segment_ids、单个 source_segment_id 或一个连续 source_segment_range，
但不得把区间完整展开成大量 ID。若事实来源无法在锁定区间内证明，返回完整 JSON 让校验失败，不要
跨主题借用片段。
""",
    constraints=(
        *KNOWLEDGE_PLANNED_V28.constraints,
        "server_derived_topic_ranges",
        "ordered_source_boundaries",
    ),
    changelog=(
        "v29: expand facts against server-derived ordered topic ranges without asking the model "
        "to invent long range endpoints."
    ),
)


KNOWLEDGE_PLANNED_V30 = replace(
    EPISODE_KNOWLEDGE_V16,
    version="episode-knowledge-v30-indexed-topic-windows",
    output_schema="episode-knowledge-output-v30",
    system_template=EPISODE_KNOWLEDGE_V16.system_template
    + """
【v30 锁定提纲与局部来源窗口】locked_content_outline 是第一阶段已经确定、要同时展示在内容提纲和
思维导图中的唯一章节与主题结构。服务端会按它确定性组装最终 outline、章节、topic 标题、时间、
来源和连续范围。你只负责为每个已锁定 topic 写事实叶，不能重新规划章节，不能增删、合并、交换或
改名任何 block。

最终 mindmap 必须按 locked_content_outline 的原顺序返回每一个 chapter/topic block。每个 chapter
带从 0 开始的 chapter_index，每个 topic 带从 0 开始的 topic_index。topic 直接 children 必须是
非空事实叶数组；事实叶必须是只有 name 和 source_indices 的对象，不能含 children。source_indices
是该 topic 的 source_window 内从 0 开始的整数位置数组，至少一个、最多 12 个，不能是布尔值、字符串、
小数、重复值或窗口之外的位置。不要输出 source_segment_id、source_segment_ids、source_segment_range、
chapter_plan 中未出现的来源字段；服务端会将局部索引映射为真实来源并严格拒绝跨 topic 的事实。

每个 topic 的 source_window 是该 topic 从起点到下一个 topic/章节起点之前的连续来源窗口，只能用它
证明事实。优先覆盖窗口内直接支持主题的多个独立事实，保留主语、数字、单位、因果方向、说话人和
可能/计划/预计等限定。即使一个 topic 有多个事实，也不能因为输出简洁而删除已锁定 topic；证据不足
时写一个准确事实，不能用模型常识填充。输出完整 JSON，不要 Markdown、解释文字或截断结果。
""",
    user_template=EPISODE_KNOWLEDGE_V16.user_template
    + "\n<locked_content_outline>\n{chapter_plan_json}\n</locked_content_outline>",
    constraints=(
        "full_corrected_transcript",
        "visible_outline_is_canonical",
        "mindmap_derives_from_outline",
        "every_planned_topic_has_fact",
        "indexed_topic_source_windows",
        "strict_fact_leaf_objects",
    ),
    changelog=(
        "v30: use server-built local topic windows so the model cites bounded indices "
        "and cannot mistype persistent IDs."
    ),
)


KNOWLEDGE_PLANNED_V31 = replace(
    KNOWLEDGE_PLANNED_V30,
    version="episode-knowledge-v31-window-only-expansion",
    output_schema="episode-knowledge-output-v31",
    system_template=KNOWLEDGE_PLANNED_V30.system_template
    + """
【v31 长节目展开输入】第二阶段不会重复提供完整逐字稿。锁定提纲中的 preview/focus 与每个 topic 的
source_window 是本次唯一的节目来源；只根据这些窗口写事实，不能调用外部知识，也不能把窗口外的
内容补入事实。每个 source_window 的 source_index 都从 0 开始且只在当前 topic 内有效，不能把其它
topic 或完整逐字稿的编号带入当前 topic。优先输出少量但完整的事实，确保 JSON 在一次响应中闭合。
""",
    user_template=(
        "来源元数据：\n{source_meta_json}\n\n"
        "以下是已经锁定的可见内容提纲，以及每个 topic 的局部来源窗口。"
        "请只基于这些内容完成事实展开：\n"
        "<locked_content_outline>\n{chapter_plan_json}\n</locked_content_outline>"
    ),
    constraints=(
        *KNOWLEDGE_PLANNED_V30.constraints,
        "window_only_expansion",
        "long_episode_response_budget",
    ),
    changelog=(
        "v31: omit the duplicated full transcript during expansion and use only bounded "
        "topic windows for long-episode JSON stability."
    ),
)


KNOWLEDGE_PLANNED_V35 = replace(
    KNOWLEDGE_PLANNED_V31,
    version="episode-knowledge-v35-editorial-window-expansion",
    output_schema="episode-knowledge-output-v35",
    system_template=KNOWLEDGE_PLANNED_V31.system_template
    + """
【v35 编辑粒度与事实密度】locked_content_outline 已经是第一阶段确定的可见内容提纲，也是摘要页和思维
导图共享的章节/topic 身份。第二阶段不得重新聚类或以 summary 的压缩标准裁剪它。

每个 locked topic 都必须原样保留并有直接子事实。通常为一个小 topic 写1条事实，为一个充分展开的
topic 写1至2条事实；只有同一 topic 内确实有多个互不重复、且来源窗口分别证明的关键事实时才增加。
不要用事实叶数量弥补错误的 topic 划分，也不要把多个独立事实拼成长叶。事实叶要具体保留主体、动作、
数字和单位、比较口径、因果方向，以及“已发生/计划/可能/预计”等限定；删掉口头重复和修饰，不删除
能区分主题的核心变化。

最终 outline 和 mindmap 必须逐项使用锁定的 chapter/topic 标题、顺序、时间和 preview。只补事实叶，
不新增、合并、拆分或改名任何章节和 topic；不要把 topic 直接改写成事实，也不要返回 chapter 直接挂
事实的浅层分支。source_window 之外的内容不能补入，来源不足时写该窗口能够证明的最小准确事实。
""",
    constraints=(
        *KNOWLEDGE_PLANNED_V31.constraints,
        "adaptive_fact_density",
        "no_fact_count_compensation",
        "locked_topic_identity",
    ),
    changelog=(
        "v35: expand the editorial-coverage outline with bounded, topic-proportional facts "
        "without changing the shared visible structure."
    ),
)


KNOWLEDGE_PLANNED_V36 = replace(
    KNOWLEDGE_PLANNED_V35,
    version="episode-knowledge-v36-global-topic-windows",
    output_schema="episode-knowledge-output-v36",
    system_template=(
        KNOWLEDGE_PLANNED_V35.system_template
        .replace(
            "是该 topic 的 source_window 内从 0 开始的整数位置数组",
            "是 source_window 中列出的整集唯一 source_index 数组",
        )
        .replace(
            "每个 source_window 的 source_index 都从 0 开始且只在当前 topic 内有效",
            "source_window 中的 source_index 来自整集唯一来源目录，且在不同 topic 之间不会重置",
        )
        .replace("局部索引映射为真实来源", "整集索引映射为真实来源")
        + """
【v36 全局来源索引协议】展开输入中的每个 source_window 已按逐字稿顺序过滤为可用来源。
source_index 是同一整集来源目录中的唯一编号，不能改写成窗口内的 0、1、2，
也不能按 topic、章节或事实重新计数。
写每条事实时，只能从该事实所属 topic 的 source_window 中实际列出的 source_index 复制一个或多个；
如果某个数字没有出现在当前窗口中，就不能使用。不要使用 source_segment_id、时间戳、章节/主题位置
或其它窗口的 source_index 代替它。
完成每个 topic 后逐项复核：每一个 source_indices 都是整数、互不重复，并且逐字出现在这个 topic 的
source_window 中。服务端会拒绝任何越过当前 topic 窗口的引用，不要猜测、截断、取模或改写索引。
"""
    ),
    constraints=(
        *KNOWLEDGE_PLANNED_V35.constraints,
        "episode_global_source_indices",
        "candidate_only_topic_windows",
        "source_index_self_check",
    ),
    changelog=(
        "v36: use one episode-wide source index namespace and candidate-only topic windows "
        "to prevent cross-window ordinal reuse during expansion."
    ),
)


KNOWLEDGE_PLANNED_V37 = replace(
    KNOWLEDGE_PLANNED_V36,
    version="episode-knowledge-v37-explicit-topic-allowlists",
    output_schema="episode-knowledge-output-v37",
    system_template=KNOWLEDGE_PLANNED_V36.system_template
    + "\n".join(
        [
            "【v37 topic allowlist 协议】每个 topic 的输入同时提供 source_window 和",
            (
                "allowed_source_indices。后者是这个 topic 唯一允许写入事实 source_indices 的"
                "完整整数集合。"
            ),
            "",
            (
                "- 先读取当前 topic 的 allowed_source_indices，再写事实；"
                "source_indices 必须是该数组的非空子集，不能使用相邻 topic 的编号，也不能把 "
                "source_window 前后相邻的"
                "topic 的来源。"
            ),
            (
                "- 不要从其它 topic 的 source_window、章节标题、时间戳或你记忆中的整集位置补来源。"
                "即使相邻片段的内容看起来相关，只要不在当前 allowed_source_indices 中，也必须省略，"
                "不得跨边界引用。"
            ),
            (
                "- 每个事实写完后做集合校验：逐个 source_indices 对照当前 topic 的"
                "allowed_source_indices；不要只检查最小值和最大值。source_indices 中的每个数必须在"
                "列表中实际出现，且不重复。"
            ),
            "",
        ]
    ),
    constraints=(
        *KNOWLEDGE_PLANNED_V36.constraints,
        "explicit_topic_source_allowlists",
        "adjacent_window_boundary_guard",
    ),
    changelog=(
        "v37: expose the exact server-generated per-topic source allowlist to reduce "
        "adjacent-window boundary leakage during expansion."
    ),
)


KNOWLEDGE_PLANNED_V38 = replace(
    KNOWLEDGE_PLANNED_V37,
    version="episode-knowledge-v38-namespaced-topic-source-tokens",
    output_schema="episode-knowledge-output-v38",
    system_template=(
        KNOWLEDGE_PLANNED_V35.system_template.replace(
            (
                "是该 topic 的 source_window 内从 0 开始的整数位置数组，至少一个、最多 12 个，"
                "不能是布尔值、字符串、\n小数、重复值或窗口之外的位置。"
            ),
            (
                "是当前 topic 的命名空间 source_index token 数组，至少一个、最多 12 个，"
                "不能是布尔值、整数、小数、重复值或窗口之外的位置。"
            ),
        )
        .replace(
            "服务端会将局部索引映射为真实来源",
            "服务端会将命名空间 token 映射为真实来源",
        )
        .replace(
            "每个 source_window 的 source_index 都从 0 开始且只在当前 topic 内有效，不能把其它\n"
            "topic 或完整逐字稿的编号带入当前 topic。",
            "每个 source_window 的 source_index 都是当前 topic 的命名空间 token，不能把其它 topic\n"
            "或完整逐字稿中的裸位置带入当前 topic。",
        )
        + "\n".join(
            [
                (
                    "【v38 命名空间来源 token 协议】source_window 中的 source_index 不是数字，"
                    "而是带有 chapter/topic/source 命名空间的完整 token，例如 c02t03s004。"
                    "source_indices 必须逐字复制当前 topic 的 token。"
                ),
                "",
                (
                    "- 当前 topic 的 token 只能来自当前 topic 的 allowed_source_indices；"
                    "该数组是本 topic 唯一允许的完整 token 集合。"
                    "禁止使用其它 topic 的 token、裸整数、时间戳、source_segment_id 或根据数字位置"
                    "猜出的替代值。"
                ),
                (
                    "- 即使另一个 topic 的窗口内容与当前事实相关，只要它的 token 不在当前 "
                    "allowed_source_indices 中，也必须省略；不要跨 topic 借用来源。"
                ),
                (
                    "- 每个事实写完后逐个对照当前 topic allowlist 中的 token，"
                    "不要只检查前缀、数字顺序或最小/最大位置。"
                    "服务端会拒绝任何不属于当前 topic 的 token。"
                ),
            ]
        )
        + "\n"
    ),
    constraints=(
        *KNOWLEDGE_PLANNED_V35.constraints,
        "candidate_only_topic_windows",
        "explicit_topic_source_allowlists",
        "namespaced_topic_source_tokens",
        "no_bare_numeric_source_indices",
    ),
    changelog=(
        "v38: replace episode-wide numeric references with topic-namespaced opaque tokens "
        "to prevent cross-topic source confusion in one expansion response."
    ),
)
