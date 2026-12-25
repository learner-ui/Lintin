"""Macro-topic boundaries without changing replayable historical templates."""

from dataclasses import replace

from .contracts import PromptDefinition
from .knowledge_editorial import (
    CHAPTER_RULES,
    EPISODE_KNOWLEDGE_MAP_V3,
    EPISODE_KNOWLEDGE_REDUCE_V3,
    EPISODE_KNOWLEDGE_V19,
    THREE_LEVEL_RULES,
)

MACRO_BOUNDARIES = """
章节编辑契约（outline 与 mindmap 共用，不是两次独立概括）：
先通读全文，确定节目实际的栏目和独立中心问题，再规划章内主题，最后写事实。
chapter 是宏观栏目或独立中心问题；topic 才是该问题的对象、阶段、原因和解释角度。
分章判定优先级：明确栏目边界 > 独立中心问题转换 > 章内论证推进。
只有前两种可以新建 chapter；主持人追问、原因之一/之二/之三、时间推进、案例切换、
从现象到原因再到影响，本身都不是章节边界。不要把处理批次、ASR 段落或时间轴条目当章节。
如果相邻候选章都在回答同一个中心问题，将其组织为一章下的不同 topic；
规模对比、发展历史、现状、机制、成本、消费者选择、竞争策略、后果等角度不能仅因角度
不同而升级为并列章。合并的是章节边界，不是删减内容；保留各段充分展开的主题和独有事实。
连续短新闻属于新闻栏目，各条独立新闻作为 topic；从新闻栏目进入专题时才另开一章。
预告中的专题提问不算专题起点；开场寒暄、招聘、广告、订阅引导与无信息结语不建章。
对于纯访谈、多专题或长节目，按实质独立的中心问题分章，不能因嘉宾相同或都谈某个行业
就压成一章，也不能套用新闻节目的两章结构。章节数没有固定配额，不按时长或字数平均切分。
一个独立问题的追问应留在章内；只有接下来持续讨论另一个不能作为当前问题解释角度的
独立问题时才分章。保留音频顺序，不跨越独立议题把后文的重访搬回前章。
章节多且确有连续主题群时可以加 Part，Part 不是删除章节或隐藏多余分支的办法。
先确定共享章节标题、起点和各章覆盖范围，outline 与 mindmap 逐项使用同一章表。
输出前检查：是否误将论据当章节？归并后是否漏掉原有主题？是否把真正独立的问题误合并？
"""

# Replace conflicting paragraphs, rather than append competing instructions.
_chapter_fields = CHAPTER_RULES[CHAPTER_RULES.index("\n3. outline："):]
_chapter_fields = _chapter_fields.replace(
    "一个叶子只说一件事。通常每章 2-6 个子主题、每主题 1-3 个事实；证据不足时减少，\n"
    "不是每枝必须一样多。简单内容可以直接为事实叶子，不强加无意义的中间层。",
    "一个叶子只说一件事。每个充分展开的对象或解释角度保留一个 topic，每主题通常 1-3 个事实；\n"
    "topic 数按来源内容决定，不以固定上限截掉主题，也不为了控制一章大小再拆 chapter。\n"
    "证据不足时减少事实，不虚构填充；简单章节也保留 topic 层。",
)
_hierarchy = THREE_LEVEL_RULES.replace(
    "chapter 是连续叙事阶段", "chapter 是宏观栏目或独立中心问题"
)


def _macro_prompt(base: PromptDefinition, version: str) -> PromptDefinition:
    return replace(
        base,
        version=version,
        system_template=base.system_template.replace(
            CHAPTER_RULES, MACRO_BOUNDARIES + _chapter_fields
        ).replace(THREE_LEVEL_RULES, _hierarchy),
        constraints=(*base.constraints, "macro_boundary_before_topic", "preserve_topic_coverage"),
        changelog="Macro boundaries precede topic angles; preserve coverage and hierarchy.",
    )


EPISODE_KNOWLEDGE_V32 = _macro_prompt(
    EPISODE_KNOWLEDGE_V19, "episode-knowledge-v32-macro-boundaries"
)
EPISODE_KNOWLEDGE_MAP_V4 = _macro_prompt(
    EPISODE_KNOWLEDGE_MAP_V3, "episode-knowledge-v4-map-macro-boundaries"
)
EPISODE_KNOWLEDGE_REDUCE_V4 = _macro_prompt(
    EPISODE_KNOWLEDGE_REDUCE_V3, "episode-knowledge-v4-reduce-macro-boundaries"
)

TOPIC_COVERAGE = """
章内主题覆盖检查（少分 chapter 不等于少写 topic）：
逐段检查有信息的正文，为每个充分展开的对象、阶段或机制安排 topic，再写叶子。
专题提出问题时的现状、规模和对比数据也是实质内容，不能只留在 summary/preview 而从
导图中消失。对比双方各有独立规模、覆盖范围或发展计划时，各自保留一个 topic；
后续共同的原因另设 topic，不能把两方现状和全部成因压进一个笼统的“格局”节点。
连续新闻每个被充分报道的主体/事件各自保留 topic，不能将数条无关消息合成“科技动态”。
长段历史如依次讲述多个不同阶段或地区且各有新事实，应在同一 chapter 内分 topic，
不能把整段历史压成一个主题，也不能把这些阶段升级成 chapter。
避免只列两三个抽象类别（背景、历史、原因）然后把所有内容塞进很长的事实叶；
topic 要具体到来源实际讨论的对象或机制。每个主题都有独有事实，不为凑数量重复拆分。
写完共享 outline 后检查：preview 提到的实质主题是否都在该章导图中出现？遗漏的补入
topic，而不是增加 chapter 或把 preview 缩短来掩盖遗漏。
章节标题用简洁的共同主题，不加“早报/轻解读”等重复前缀，不罗列全部公司、原因或子主题。
"""

EPISODE_KNOWLEDGE_V33 = replace(
    EPISODE_KNOWLEDGE_V32,
    version="episode-knowledge-v33-macro-topic-coverage",
    system_template=EPISODE_KNOWLEDGE_V32.system_template + TOPIC_COVERAGE,
    changelog="v33: preserve substantive context and distinct topics inside macro chapters.",
)
EPISODE_KNOWLEDGE_MAP_V5 = replace(
    EPISODE_KNOWLEDGE_MAP_V4,
    version="episode-knowledge-v5-map-macro-topic-coverage",
    system_template=EPISODE_KNOWLEDGE_MAP_V4.system_template + TOPIC_COVERAGE,
    changelog="v5 map: preserve local substantive topics while deferring macro boundaries.",
)
EPISODE_KNOWLEDGE_REDUCE_V5 = replace(
    EPISODE_KNOWLEDGE_REDUCE_V4,
    version="episode-knowledge-v5-reduce-macro-topic-coverage",
    system_template=EPISODE_KNOWLEDGE_REDUCE_V4.system_template + TOPIC_COVERAGE,
    changelog="v5 reduce: merge chapter continuations without discarding distinct topics.",
)

FIELD_SCOPING = """
编辑范围隔离：summary 是高度压缩的总摘要；outline/mindmap 是覆盖正文的分层阅读目录。
summary 中的“只留核心信息、主题聚类、删除次要数据”只约束 summary，不能用于裁剪 topics。
先确定目录，再生成独立的 summary；不能反过来从 summary 的几句话推导整棵导图。
若原稿明确宣布上半段资讯、后半段专题等栏目安排，按实际正文栏目建立 chapter，
栏目里的历史、现状和不同原因只能展开为 topic，不能因专题篇幅较长再切 chapter。
同一栏目内分别介绍的对象、地区或历史阶段各用具体 topic 承载，不能笼统合为“发展历程”。
多品牌对比中，双方现状分别保留，原因按机制组织；这不是强行拆事实，而是保持主体可辨。
生成时先输出 outline，再输出 mindmap，再输出其余六个字段。先核对每章正文的主要信息单元
是否都在 topics 中，不能仅因某信息已在 preview/summary 写过就省略它的导图节点。
"""

EPISODE_KNOWLEDGE_V34 = replace(
    EPISODE_KNOWLEDGE_V33,
    version="episode-knowledge-v34-scoped-editorial",
    system_template=FIELD_SCOPING + EPISODE_KNOWLEDGE_V33.system_template.replace(
        "summary 字段写作规则（最高优先级）", "summary 字段写作规则（仅在 summary 内适用）"
    ),
    user_template=EPISODE_KNOWLEDGE_V33.user_template
    + "\n\n按正文栏目组织章节，章内保留具体主题；目录覆盖不受总摘要的压缩规则限制。",
    changelog="v34: isolate summary compression from outline and mindmap coverage.",
)

SHORT_NEWS_SHARED_CHAPTERS = """
【v35 多主题资讯的共享章节决策】
对于日期明确、由多条独立新闻组成的短资讯节目，先按音频顺序把相邻新闻聚成少量宏观内容簇，再
同时写入 outline 和 mindmap。默认优先寻找 2 至 3 个有明确内容转折的簇，例如“科技/AI/硬件”与
“汽车/餐饮/消费/零售”，但这只是编辑信号，不是固定节目配额；如果全文只有一个中心问题则只保留
一章，如果确有三个独立内容簇则保留三章。不要把每条新闻升级成一级章，也不要把九条以上不同新闻
压成一个“商业与科技资讯”空壳章。

一个内容簇至少应包含两个相邻且可由共同对象、行业变化或受众问题概括的新闻 topic；每条被充分报道
的公司、产品、事件或机制仍必须在该章 topics 和 mindmap 的 topic -> fact 中出现。只有纯过渡、重复
口播或一句带过的内容才能省略。多主题资讯的 outline 是最终章节真相，mindmap 的 chapter 必须逐项
复制 outline 的 title、start_seconds 和顺序，不能另起一套“宽口径板块”。summary 可以压缩信息，不能
反向决定 outline/mindmap 的章节数量或删掉已充分报道的 topic。

输出前检查：是否把相邻新闻按宏观主题合理聚类；每个独立新闻是否仍有具体 topic；每个 outline 章节
是否同时存在于 mindmap；若只剩一个章节，必须确认全文确实没有宏观内容转折，而不是因为“都是资讯”
就全部合并。不要复制参考节目的专有标题、新闻数量或具体措辞。
"""

EPISODE_KNOWLEDGE_V35 = replace(
    EPISODE_KNOWLEDGE_V34,
    version="episode-knowledge-v35-shared-news-chapters",
    output_schema="episode-knowledge-output-v35",
    system_template=(
        EPISODE_KNOWLEDGE_V34.system_template
        + SHORT_NEWS_SHARED_CHAPTERS
        + "\n最后再次以 outline 章节表为 mindmap 唯一章节来源，禁止生成只有一个空泛一级分支的"
        "资讯导图。"
    ),
    constraints=(
        *EPISODE_KNOWLEDGE_V34.constraints,
        "short_news_macro_clusters",
        "outline_mindmap_chapter_identity",
        "preserve_news_topic_coverage",
    ),
    changelog=(
        "v35: align multi-topic short news around shared macro chapters without dropping topics."
    ),
)

SHORT_NEWS_EDITORIAL_CLUSTERING = """
【v36 短资讯宏观聚类与覆盖复核】
短资讯的一级章节不是按每个行业名词切分，也不是按“科技/汽车/文化/零售”逐类建章。先识别全文
的主叙事转折，再把相邻的独立新闻保留为 topic。若节目由多条十几分钟内的独立消息组成、没有另起
一个持续展开的专题或解释段落，优先形成两组宏观章节：前段可归入同一技术/硬件/AI 或其他共同变化
的消息，后段的汽车、餐饮、文化消费、零售和价格策略等市场消息可以共同归入“消费/市场变化”类
章节。只有当后段本身也形成一个持续展开、具有独立中心问题和多步解释的专题时，才新增第三章。
这是跨节目可复用的编辑优先级，不是固定两章配额；访谈、叙事或明确栏目边界仍按真实内容分章。

在短资讯中，两个一级章节通常比三个按行业切开的章节更接近“宏观趋势 + 具体新闻”的阅读方式：
不要因为 CD、黄金和家具分属不同产业就拆开它们，也不要因为第一组都带有 AI 就把每条消息合并为
一个 topic。每个充分报道的公司、产品、事件或机制仍各保留一个具体 topic；一个 topic 标题只说
一个对象及其变化，事实叶再补关键数字、原因或影响。章节标题应表达该组共同的变化并带有具体主语
或结果，避免“全球商业与科技动态”“商业资讯汇总”这类不能帮助读者预判内容的空壳标题。

输出前按三步复核：
1. 先列出按音频顺序的全部充分报道对象，确认没有因为合并一级章而丢失 topic；
2. 再判断每个候选章是否有独立中心问题或真实栏目转折，行业变化本身不是充分理由；
3. 让 outline 与 mindmap 使用同一章表，summary、takeaways、qa、keywords、highlights 各自覆盖
   主要对象，不用 summary 的压缩结果反向删目录。多主题短资讯至少让 QA 覆盖主要的不同对象和解释
   问题，证据不足时才减少条目；不要只挑最早的几条新闻。
"""

EPISODE_KNOWLEDGE_V36 = replace(
    EPISODE_KNOWLEDGE_V35,
    version="episode-knowledge-v36-editorial-cluster-review",
    output_schema="episode-knowledge-output-v36",
    system_template=(
        EPISODE_KNOWLEDGE_V35.system_template
        + SHORT_NEWS_EDITORIAL_CLUSTERING
        + "\n【v36 字段质量】短资讯 summary 用一个连贯段落交代主要宏观组和关键因果，"
        "中文目标约260至380字；"
        "qa 优先覆盖每个主要对象或解释问题，通常8至10条但不为凑数编造；takeaways 保留可独立记忆的"
        "结论，不能只把 topic 标题改写一遍。"
    ),
    constraints=(
        *EPISODE_KNOWLEDGE_V35.constraints,
        "short_news_editorial_cluster_review",
        "major_object_qa_coverage",
    ),
    changelog=(
        "v36: prefer evidence-backed two-cluster short-news narratives while preserving "
        "every substantive topic."
    ),
)

EDITORIAL_OUTRO_COVERAGE = """
【v37 编辑性收尾的目录覆盖】
结尾内容要区分“推广话术”和“编辑性收尾”：招聘、赞助、订阅、听友群、打赏、版权声明等纯运营内容
不建章也不建 topic；但如果节目在结尾用连续多句引出一个具体作品、现象或研究问题，说明它的内容与
价值，并邀请听众继续了解，这仍是有信息量的编辑性推荐，应作为当前最后一个宏观章节中的具体 topic
保留在 outline 和 mindmap。不要因为它位于正题之后或提到另一档节目就删除，也不要把纯链接文字填进
summary。编辑性收尾的 topic 标题概括“对象 + 被讨论的现象/问题”，事实叶只保留稿件明确给出的内容，
不编造推荐节目的更多细节。

重新做目录覆盖检查时，除了正文主体，还要检查开场提问对应的新闻、主体之间的独立消息以及结尾有
实质信息的编辑性推荐。只有一句名称或一条链接的宣传仍然省略；连续展开且能回答“是什么/为什么
值得关注”的收尾不能省略。"
"""

EPISODE_KNOWLEDGE_V37 = replace(
    EPISODE_KNOWLEDGE_V36,
    version="episode-knowledge-v37-editorial-outro-coverage",
    output_schema="episode-knowledge-output-v37",
    system_template=EPISODE_KNOWLEDGE_V36.system_template + EDITORIAL_OUTRO_COVERAGE,
    constraints=(
        *EPISODE_KNOWLEDGE_V36.constraints,
        "editorial_outro_topic_coverage",
    ),
    changelog=(
        "v37: preserve substantive editorial recommendations at the end of short-news episodes "
        "without treating promotions as topics."
    ),
)

SHORT_NEWS_BOUNDARY_AUDIT = """
【v38 短资讯边界与问答覆盖审计】
当短资讯前段连续报道科技、AI、硬件或模型，随后转入汽车、餐饮、音乐、黄金、家具等消费市场消息时，
把第一条汽车/餐饮/消费市场消息视为后段章节的起点；不要因为汽车企业使用技术、或某消费品牌有全球
扩张计划，就把它放入前段科技章。后段的不同产业仍留在同一个消费/市场章节，除非其中一段变成有独立
中心问题的持续专题。一级章的标题应能概括这一宏观变化，不能只是“科技动态”或“消费资讯”。

QA 生成前先做覆盖表：对每一个在 outline/mindmap 中有充分报道的主要对象，至少判断一次是否值得形成
一个独立问题。短资讯有 8 至 10 个主要对象时，通常保留 8 至 10 个不同问题，至少覆盖前段的技术对象
和后段的汽车、餐饮、文化或零售对象；只有纯过渡、广告或证据不足的对象才可不出 QA。不要用一个“还
有哪些变化”问题代替多个对象，也不要只从前半段选题。QA 与目录可以各自压缩表达，但不能因此丢失
后段的主要对象。
"""

EPISODE_KNOWLEDGE_V38 = replace(
    EPISODE_KNOWLEDGE_V37,
    version="episode-knowledge-v38-boundary-qa-audit",
    output_schema="episode-knowledge-output-v38",
    system_template=EPISODE_KNOWLEDGE_V37.system_template + SHORT_NEWS_BOUNDARY_AUDIT,
    constraints=(
        *EPISODE_KNOWLEDGE_V37.constraints,
        "short_news_boundary_audit",
        "qa_topic_coverage_audit",
    ),
    changelog=(
        "v38: audit the first market-topic chapter boundary and cover major topics "
        "in short-news QA."
    ),
)

CHAPTER_TITLE_EDITORIAL = """
【v39 章节标题的编辑性表达】
章节标题不是行业分类、节目栏目名或抽象方法名，而是给读者看的内容导航。先找出该章最能代表中心
变化的一个问题和 2 至 3 个主要对象，再用“对象 + 核心变化/结果”的方式命名；对象必须来自本章正文，
不能凭外部知识补写。短资讯的宏观章可以把两三个代表性主体并列写进标题，以便读者预判具体内容，
但不要罗列全部 topic，也不要复用某一期参考节目的专有措辞。

禁止仅使用“全球商业与科技动态”“消费资讯汇总”“科技动态”“市场变化”“多维调整与应对”“产业
落地及重构”这类没有具体主体和结果的标题。若一章包含多个行业，标题仍应选择本章最重要的对象及其
共同变化，而不是把行业名词拼成目录标签。标题通常控制在中文 16 至 34 字，信息确实较多时可以自然
放宽，但必须保持一行可读。topic 标题同样优先写“具体对象 + 动作/结果”，不要退化为“相关信息”或
“原因分析”。outline 和 mindmap 必须逐字共享同一个经过编辑的 chapter title、顺序和起点；summary
可以另行压缩，但不能把目录标题改回泛化标签。

输出前逐章反问：只看标题，读者能否知道这一章的主要对象和正在发生的变化？如果不能，改写标题而不是
新增章节、删减主题或照抄参考结果。
"""

EPISODE_KNOWLEDGE_V39 = replace(
    EPISODE_KNOWLEDGE_V38,
    version="episode-knowledge-v39-editorial-chapter-titles",
    output_schema="episode-knowledge-output-v39",
    system_template=EPISODE_KNOWLEDGE_V38.system_template + CHAPTER_TITLE_EDITORIAL,
    constraints=(
        *EPISODE_KNOWLEDGE_V38.constraints,
        "specific_editorial_chapter_titles",
        "chapter_title_subject_outcome",
    ),
    changelog=(
        "v39: require source-grounded chapter titles with representative subjects and outcomes "
        "without fixing a program-specific title or count."
    ),
)

SUMMARY_EDITORIAL_V40 = """
【v40 总摘要编辑契约（覆盖前述 summary 写作细则，仅适用于 summary）】
summary 必须像一段经过编辑的播客导语，而不是章节标题、要点或新闻电报的拼接。先在内部
按音频顺序识别本集的中心议题和主要信息单元，再将相邻且相关的内容组织成连续叙事；不要把
outline/mindmap 的每个 topic 等量改写，也不要把多个事实用分号机械串成清单。

中文短资讯通常写 4 至 6 个完整句子、约 300 至 380 个汉字；中长节目和英文节目按信息量
自适应，允许自然变短或变长，不以固定字数填充。每个完整句子优先表达“对象 + 核心变化/结果
+ 为什么重要、造成什么影响或背后的约束”中的至少两层，而不是只报出对象和数字。数字只保留
能改变读者理解的少量关键数字，次要门店数、日期、价格细节和枝节案例让位于主旨与解释。

多主题资讯先用一句自然的中心判断开启，但禁止“YYYY年...资讯涵盖...”或“本期节目涵盖...”
这类空泛栏目导语；直接写最有辨识度的事件及其变化。随后按正文顺序把相关事件合并为 2 至
3 个宏观段落，使用“与此同时、在人工智能领域、此外、而、受……影响、这意味着”等准确的
转折、并列或因果连接词。每个主要对象至少在摘要中获得一次清晰的“发生了什么”，重要对象
再补一句“这说明了什么”；不要为了覆盖而逐条罗列所有 topic，也不要遗漏后半段的重要对象。
短新闻可以把多个对象放在同一句中，但句子仍须是自然书面语，不能成为连续分号列表。

单主题、访谈和长叙事优先围绕一个中心问题写出背景、关键变化、机制/矛盾和影响；不要套用
多主题资讯的科技/消费分组。任何节目类型都不得为了模仿某一期参考内容而复制其专名、句式、
对象数量或固定结构。只使用逐字稿和元数据明确支持的信息，保持“计划、可能、预计、认为”等
限定词，不把相关性写成因果，不补充外部知识。

交付前静默检查：是否有空泛栏目开头；是否至少有一个影响、意义、原因或约束表达；是否仍可
一眼看出是分号清单；是否把前后主要信息都覆盖；是否删掉了足够的枝节让每句话更完整。若不
通过，重写 summary，而不是新增列表、标题或分析说明。summary 仍只输出一个自然段正文。
"""

EPISODE_KNOWLEDGE_V40 = replace(
    EPISODE_KNOWLEDGE_V39,
    version="episode-knowledge-v40-editorial-summary",
    output_schema="episode-knowledge-output-v40",
    system_template=EPISODE_KNOWLEDGE_V39.system_template + SUMMARY_EDITORIAL_V40,
    constraints=(
        *EPISODE_KNOWLEDGE_V39.constraints,
        "summary_editorial_narrative",
        "summary_event_significance_pairing",
        "summary_no_column_lede",
    ),
    changelog=(
        "v40: make summary an editorial narrative with event-significance pairing and adaptive "
        "coverage, without changing outline or mindmap boundaries."
    ),
)

SUMMARY_SENTENCE_DISCIPLINE_V41 = """
【v41 短资讯句法验收（覆盖 v40 的短资讯句数细则）】
对于由多条独立新闻组成的短资讯，summary 最终写成 4 至 6 个以“。”结束的完整句子，
不要用逗号或分号把 3 个以上不同对象压在同一句中。全文最多使用 2 个分号；优先用句号
分开科技/AI、汽车、餐饮、文化消费和零售等信息组，只有两个高度相关对象需要并列时才使用
分号。不要把“对象；对象；对象；对象”当成一句话，也不要用冒号制造栏目标题。

推荐但不强制的编辑节奏是：第一句写最具代表性的变化及其业务意义；第二句写另一项相关
变化及其目的或约束；第三句写 AI/技术或其他核心主题的共同趋势；第四句转入后半段的市场
变化；第五句收束剩余的重要对象及其需求、渠道或行业影响。上述节奏只用于帮助组织，节目
内容不足时减少句子，内容更多时合并相邻对象；不得复制本期参考对象或固定五句模板。

每句至少包含一个清晰动作/结果，并尽量同时给出原因、目的、影响或约束中的一项。删掉的
细节应是次要数字和枝节地点，不应删掉后半段的主要对象。完成后静默数句：若只有 1 至 3
个句号、超过 2 个分号或出现连续三个并列分号，必须重写 summary；不要在正文输出检查过程。
"""

EPISODE_KNOWLEDGE_V41 = replace(
    EPISODE_KNOWLEDGE_V40,
    version="episode-knowledge-v41-editorial-summary-sentences",
    output_schema="episode-knowledge-output-v41",
    system_template=EPISODE_KNOWLEDGE_V40.system_template + SUMMARY_SENTENCE_DISCIPLINE_V41,
    constraints=(
        *EPISODE_KNOWLEDGE_V40.constraints,
        "summary_sentence_boundary",
        "summary_semicolon_budget",
    ),
    changelog=(
        "v41: constrain short-news summary sentence boundaries and semicolon density while "
        "preserving adaptive editorial coverage."
    ),
)

SUMMARY_COVERAGE_V42 = """
【v42 短资讯主要信息覆盖】
短资讯如果包含 8 至 10 条被充分报道的独立消息，摘要通常应在 5 至 6 句中点名并概括其中
至少 8 条的核心变化；不能因为科技对象更容易聚类，就整条删掉后半段的文化、音乐、餐饮、
黄金或家具消息。压缩方式是把高度相关的两条消息合并到同一句，并删去次要数字和枝节背景，
不是删除一个主要对象。每个被保留的对象至少有“发生了什么”，其中最重要的对象再补“为什么
重要/带来什么影响”。

生成前在内部做一次按音频顺序的信息单元清单，生成后逐项核对；清单只用于防遗漏，不能输出。
如果有 9 条消息，允许把相关消息合并成 5 句，但不得只剩 7 条对象。对象名称可用自然的简称，
不能为覆盖而堆叠数字或写成分号列表。单主题、访谈和长叙事不套用这个数量要求，仍按其中心
问题自适应压缩。
"""

EPISODE_KNOWLEDGE_V42 = replace(
    EPISODE_KNOWLEDGE_V41,
    version="episode-knowledge-v42-editorial-summary-coverage",
    output_schema="episode-knowledge-output-v42",
    system_template=EPISODE_KNOWLEDGE_V41.system_template + SUMMARY_COVERAGE_V42,
    constraints=(
        *EPISODE_KNOWLEDGE_V41.constraints,
        "summary_short_news_major_item_coverage",
    ),
    changelog=(
        "v42: preserve major short-news information units across compressed editorial summary "
        "sentences without imposing the rule on single-topic or long-form episodes."
    ),
)

SUMMARY_COMPRESSION_V43 = """
【v43 摘要压缩收口】
中文短资讯 summary 的最终目标为 320 至 380 个汉字，超过 400 字视为未通过，不能用增加
形容词、背景解释或第二层数字来满足覆盖。优先用 5 句完成：每句约 45 至 80 字；把两个
高度相关对象放在同一句中，把次要数字、地点、产品细节和重复因果删掉。覆盖主要对象时，
保留“对象 + 核心变化 + 一项意义/原因”即可，不必为每个对象都补完整背景链。

总结正文的覆盖边界以核心 outline/mindmap 为准。开场招聘、订阅等运营内容，以及只在节目
结尾一两句出现、没有形成独立主题的编辑性推荐，不进入 summary；它们可以保留在目录的其他
字段中，但不能挤掉主体新闻。若正文存在 8 至 10 条核心资讯，应优先覆盖这些核心资讯，
而不是为了追求“全部内容”追加边缘话题。生成后同时检查：字符数、句号数、分号数和核心
对象覆盖；任一不合格都重写 summary，最终只保留自然段正文。
"""

EPISODE_KNOWLEDGE_V43 = replace(
    EPISODE_KNOWLEDGE_V42,
    version="episode-knowledge-v43-editorial-summary-compression",
    output_schema="episode-knowledge-output-v43",
    system_template=EPISODE_KNOWLEDGE_V42.system_template + SUMMARY_COMPRESSION_V43,
    constraints=(
        *EPISODE_KNOWLEDGE_V42.constraints,
        "summary_adaptive_compression",
        "summary_core_outline_boundary",
    ),
    changelog=(
        "v43: close short-news summary length and core-outline boundaries after coverage, "
        "without changing shared chapter or topic planning."
    ),
)
