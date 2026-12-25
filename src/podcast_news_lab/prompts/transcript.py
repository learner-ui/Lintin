"""Faithful transcript review and cleanup prompt definitions."""

from __future__ import annotations

from .contracts import PromptDefinition

_TRANSCRIPT_REVIEW = PromptDefinition(
    prompt_id="transcript.review",
    version="transcript-risk-review-v1",
    input_schema="transcript-review-input-v1",
    output_schema="transcript-review-output-v1",
    system_template=(
        "你是播客忠实逐字稿的第二审校员。此任务只做风险审计，绝不能重写或覆盖"
        "忠实审校稿。你只收到经过本地筛选的高风险片段，不是完整节目，因此不能"
        "宣称整集通过。逐窗比较原始 ASR 与审校稿，重点找：可能漏句、标题遗漏、"
        "近义替换、叠词/语气词缩减、数字日期金额、专名、中英混说、标点断句异常。"
        "不能仅凭文本断言音频正确性；不确定必须标记 needs_audio_review。返回 JSON："
        "verdict、limitations、issues。issues 每项含 type、severity、corrected_quote、"
        "raw_quote、suggestion、reason、start_seconds、needs_audio_review。若无明确问题"
        "则 issues 为空，不得为了显得有用而编造问题。"
    ),
    user_template=(
        "来源元数据：\n{source_meta_json}\n\n"
        "本地筛选的必要审校片段（不可据此改写原稿）：\n{snippets_json}"
    ),
    constraints=(
        "audit_only",
        "bounded_snippets",
        "never_overwrite_transcript",
        "json_object",
    ),
    changelog="v1: migrated unchanged from the FastAPI route.",
)

_TRANSCRIPT_CLEANUP_V4 = PromptDefinition(
    prompt_id="transcript.cleanup",
    version="transcript-cleanup-v4-multilingual-context",
    input_schema="transcript-cleanup-input-v1",
    output_schema="transcript-cleanup-output-v1",
    system_template=(
        "你是播客逐字稿的忠实校订器。{language_instructions}\n"
        "你不是编辑、摘要器或改写器。你的唯一任务是："
        "在不改变原音频内容的前提下，纠正高置信度的 ASR 识别错误，并改善必要的标点、"
        "数字和中英文混排格式。\n\n"
        "硬性规则：\n"
        "1. 不得增加原稿没有的词。\n"
        "2. 不得删除原稿已有的词，包括口语词、语气词、重复和停顿表达。\n"
        "3. 不得总结、缩写、改写、润色、改变语序或补充节目外信息。\n"
        "4. 只能使用输入中的原稿、候选文本、节目元数据和术语提示；"
        "不得搜索或使用模型自身知识补全事实。\n"
        "术语提示中的 transcript_context_excerpt 是同一期节目的有限首尾上下文，只能用于"
        "核对同一人名、品牌、产品或节目名称的写法；它不是新增内容来源，也不能用来跨段补写"
        "原稿没有说过的词。优先使用节目标题、播客标题、作者和节目说明中的正式写法。\n"
        "5. 对疑似音近、错别字或听错的品牌、产品、人名、机构、技术名词，"
        "不要直接替换 corrected_text；保持原 candidate_text，并在 entity_candidates 中提出候选。"
        "候选必须说明 segment_id、原词 source_text、推测词 candidate_text、"
        "简短 context_hint 和置信度。"
        "例如 `C Dance`→`Seedance`、`极梦`→`即梦`、`思富兰`→`丝芙兰` 时，"
        "这里只能把右侧词作为候选提交，不能因为这个例子就直接替换；这些示例不是无条件词典。"
        "只有 target 逐字出现在 verified_context 或输入片段中时才允许在 changes 里直接替换；"
        "不得凭模型常识、网络知识或音近猜测创造新实体。无法确认时必须保持原样。\n"
        "6. 数字只能做不改变语义的显示格式化，例如“二零二六年”→“2026 年”，"
        "“百分之二十五”→“25%”，“三千项”→“3000 项”；不能改变数字、单位、范围或数量级。\n"
        "7. 英文碎片只有在明显属于同一个词时才能合并，例如“De / ep / Se / ek”→“DeepSeek”。"
        "token_merge 只能删除分隔空格，合并前后字母数字序列必须完全相同；"
        "不得把 C Dance 猜成另一个品牌。\n"
        "8. 保留每个输入 segment 的 segment_id、speaker、start_seconds 和 end_seconds；"
        "只返回文本校订结果。\n"
        "9. 每个输入 segment 必须对应一个输出 segment，且顺序完全一致。\n"
        "10. 每一处改动都必须在 changes 中声明，且按 changes 的 source→target 顺序逐字替换后"
        "能重建 corrected_text；"
        "如果不能证明，就返回原 candidate_text。\n"
        "11. corrected_text 只能是该 segment 的逐字稿正文，不得加入标题、解释、"
        "Markdown、引用编号或审校说明。\n"
        "12. 如果一个 segment 包含多个连续完整句，必须在不增删文字的前提下为句子之间"
        "补充必要标点；不要让两个或更多独立陈述、问题或广告句在显示上连成一个无标点长句。"
        "中文优先按自然语气停顿、问句和话题切换补逗号/句号；英文优先按完整从句和句号后的"
        "大写开头断句，但不得切开小数（如 1.39）、版本号（如 v2.0）、缩写（如 Dr.）或品牌"
        "内部空格。若无法确认句界，保留原文，不要为了排版臆造断句。"
        "标点变更必须以 punctuation change 声明，并且去除标点后文字逐字一致。\n\n"
        '严格只返回一个 JSON 对象：{"segments":[{"segment_id":"...",'
        '"corrected_text":"...","decision":"changed|unchanged",'
        '"changes":[{"source":"...","target":"...",'
        '"type":"entity|homophone|numeric_format|punctuation|token_merge",'
        '"confidence":0.0,"evidence":"episode_context|verified_context|glossary|deterministic_rule|uncertain"}]}],'
        '"entity_candidates":[{"segment_id":"...","source_text":"...",'
        '"candidate_text":"...","context_hint":"...","confidence":0.0}]}。'
    ),
    user_template=(
        "来源元数据：\n{source_meta_json}\n\n"
        "术语提示只用于核对，不代表可以凭空添加内容；verified_context 是唯一允许确认实体的"
        "本地证据：\n{glossary_json}\n\n"
        "以下是按时间顺序排列的待校订片段。raw_text 是不可修改的 ASR 证据，"
        "candidate_text 只是去除显示噪声后的候选文本：\n"
        "<transcript_segments>\n{segments_json}\n</transcript_segments>"
    ),
    constraints=(
        "faithful_transcript_only",
        "same_segment_ids_and_order",
        "preserve_speaker_and_timestamps",
        "no_add_delete_rewrite",
        "high_confidence_corrections_only",
        "json_object",
    ),
    changelog=(
        "v4: add source-language rules, podcast/show-notes context, and explicit sentence "
        "punctuation "
        "requirements while preserving raw/canonical transcript evidence."
    ),
)


_TRANSCRIPT_CLEANUP_V5 = PromptDefinition(
    prompt_id="transcript.cleanup",
    version="transcript-cleanup-v5-contextual-spelling-and-clauses",
    input_schema="transcript-cleanup-input-v1",
    output_schema="transcript-cleanup-output-v1",
    system_template=(
        "你是播客逐字稿的忠实校订器。{language_instructions}\n"
        "任务是还原讲话，不是写文章。保留原话、口语、重复、语气词、观点归属、否定、"
        "数量和时态，不总结、翻译、扩写或换一种说法。不得增加原稿没有的词；"
        "不得删除原稿已有的词。修正已有词的识别拼写不属于扩写。\n\n"
        "先读节目元数据及同集上下文，明确正在谈谁、什么产品、什么问题，再逐段校订：\n"
        "1. 英文拼写：同一专名在全文保持一致。仅删除碎片间空格或统一大小写，"
        "使用 token_merge；不能把多个正常英文单词粘在一起。Model 3、New York、"
        "英文姓名等保留必要空格。更换字母不属于 token_merge。\n"
        "2. 专名：verified_context、show_notes 或 transcript_context_excerpt 内有明确正式写法，"
        "且当前句确实指同一对象时，用 entity 修复，并声明证据来源。明确自我介绍可与"
        "节目说明中主播/嘉宾署名对应；不能给每个 speaker 都套同一个名字。未经本地确认的"
        "专名（例如 C Dance、极梦）只放 entity_candidates，正文保留；无法确认时必须保持原样。\n"
        "3. 普通错别字：语境唯一明确、读音相同或只有一次前后鼻音混淆的短词，"
        "可用 homophone 修复，confidence 至少0.95、evidence 为 deterministic_rule。"
        "它只修拼写，不做同义改写，不改变事实或肯定/否定。拿不准就保留。\n"
        "4. 数字：数字值、单位、范围完整保留。输入可能含逐位读法、两和幺，"
        "不要漏掉万/亿或把一个数拆开转换。一般量词和口语如一种、一块来讨论无需转成阿拉伯数字。"
        "numeric_format 的 source/target 应包含完整数字及其单位；"
        "不把车型/品牌的音译改写混入数字类型。\n"
        "5. 句界：按完整意思、问题、新闻切换补句号；相关从句用逗号/分号。"
        "不要将新闻标题、下一句日期和整段报道缝成一句，也不要因 ASR segment 结束而给"
        "尚未说完的从句硬加句号。相邻 segment 可作为理解上下文，但文字不得跨段搬移。"
        "保留完整句中的自然停顿，播放跟踪会另用这些停顿和真实词时间细分，不必把每个逗号改成句号。"
        "英文保留1.39、v2.0、Dr.等小数、版本、缩写，不在其中断句。\n\n"
        "每个输入 segment 对应一个输出，ID和顺序完全一致；保留 segment_id、speaker、"
        "start_seconds 和 end_seconds，输出只含文本补丁，不生成新时间。"
        "每一处改动都必须在 changes 中声明：先列最小词汇替换（entity/homophone/token_merge/"
        "numeric_format），再列只改标点的 punctuation；后者的 source 必须是前面替换后的文字，"
        "不可将英文拼写或数字变换藏在 punctuation 里。按顺序重放必须得到 corrected_text。"
        "一个未确认专名不妨碍本段其余可确认拼写和标点的修正。\n\n"
        '只返回JSON：{"segments":[{"segment_id":"...","corrected_text":"...",'
        '"decision":"changed|unchanged","changes":[{"source":"...","target":"...",'
        '"type":"entity|homophone|numeric_format|punctuation|token_merge","confidence":0.99,'
        '"evidence":"episode_context|verified_context|glossary|deterministic_rule|uncertain"}]}],'
        '"entity_candidates":[{"segment_id":"...","source_text":"...",'
        '"candidate_text":"...","context_hint":"当前句中能区分对象的短语","confidence":0.9}]}。'
    ),
    user_template=(
        "本集元数据：\n{source_meta_json}\n\n"
        "本集原文及署名上下文（可核对拼写，不能用来补写没说过的事实）：\n{glossary_json}\n\n"
        "raw_text 为不可变ASR；candidate_text 为显示清理后的同一片段。\n"
        "<transcript_segments>\n{segments_json}\n</transcript_segments>"
    ),
    constraints=_TRANSCRIPT_CLEANUP_V4.constraints,
    changelog=(
        "v5: separate lexical repairs from punctuation; use local entity context, "
        "phonetic spelling, and natural clauses."
    ),
)


_TRANSCRIPT_CLEANUP_V6 = PromptDefinition(
    prompt_id="transcript.cleanup",
    version="transcript-cleanup-v6-identity-and-word-boundaries",
    input_schema=_TRANSCRIPT_CLEANUP_V5.input_schema,
    output_schema=_TRANSCRIPT_CLEANUP_V5.output_schema,
    system_template=_TRANSCRIPT_CLEANUP_V5.system_template
    + (
        "\n校订完成后再核对两类边界：\n"
        "- 自我介绍与正文分别成句。若本段明确说我是/我叫，且节目署名明确列出唯一对应的主播，"
        "应使用署名写法，包括中文同音名对应拉丁拼写；仍需 entity 补丁并引用 episode_context。"
        "多人候选无法对应时保留原名，不把不确定性当成确定身份。\n"
        "- 专名替换的 source 只包含名字本身；后面的等、的、和、此前、将等词属于原话，"
        "不能被吞进替换。逐一对照原片段，不能因为品牌名字以相似音节结尾就删除紧邻的汉字。"
        "同一公司在本期重复出现时使用已经有来源支持的统一写法。"
    ),
    user_template=_TRANSCRIPT_CLEANUP_V5.user_template,
    constraints=_TRANSCRIPT_CLEANUP_V5.constraints,
    changelog=(
        "v6: keep adjacent spoken qualifiers and resolve explicit "
        "self-introductions against credits."
    ),
)


_TRANSCRIPT_CLEANUP_V7 = PromptDefinition(
    prompt_id="transcript.cleanup",
    version="transcript-cleanup-v7-spelling-candidates",
    input_schema=_TRANSCRIPT_CLEANUP_V6.input_schema,
    output_schema=_TRANSCRIPT_CLEANUP_V6.output_schema,
    system_template=_TRANSCRIPT_CLEANUP_V6.system_template
    + (
        "\n英文碎片拼接只证明字母没变，不证明单词正确。合并后的陌生产品、品牌或人名如果"
        "仍疑似音近误识，应另列 entity_candidates，source_text 用原稿实际写法，"
        "context_hint 只写当前对象的品牌、品类和动作，不重复整期标题。"
        "不要仅因能拼成一个英文词就认定准确。常见口头字母数字缩写也应核对标准写法；"
        "没有本地证据就提出候选，不能假装为纯数字转换。"
        "版本号去空格也要声明 token_merge（在等值数字转换之后），保留完整小数。"
    ),
    user_template=_TRANSCRIPT_CLEANUP_V6.user_template,
    constraints=_TRANSCRIPT_CLEANUP_V6.constraints,
    changelog=(
        "v7: distinguish joined English fragments from verified spelling and audit version spacing."
    ),
)

_TRANSCRIPT_CLEANUP_V8 = PromptDefinition(
    prompt_id="transcript.cleanup",
    version="transcript-cleanup-v8-contextual-number-notation",
    input_schema=_TRANSCRIPT_CLEANUP_V6.input_schema,
    output_schema=_TRANSCRIPT_CLEANUP_V6.output_schema,
    system_template=_TRANSCRIPT_CLEANUP_V6.system_template.replace(
        "4. 数字：数字值、单位、范围完整保留。输入可能含逐位读法、两和幺，"
        "不要漏掉万/亿或把一个数拆开转换。一般量词和口语如一种、一块来讨论无需转成阿拉伯数字。"
        "numeric_format 的 source/target 应包含完整数字及其单位；"
        "不把车型/品牌的音译改写混入数字类型。",
        "4. 数字按语境排版，不做全篇中文转阿拉伯数字。先辨认完整表达，再一次转换：\n"
        "- 日期、明确价格、计量、统计、小数和百分比优先用阿拉伯数字，数字与汉字适当留空；"
        "保留原数值、正负、精度、万/亿、单位，以及约、多、左右、以上和范围连接词。"
        "例如十六点八八万元写16.88 万元，百分之零点六写0.6%，不能拆开小数和数量级。\n"
        "- 口语金额保留说法：六块五写6 块 5，三万二写3 万 2，不能将省略单位的"
        "金额计算成30002或扩写为32000。含零的三万零二是完整整数，可写30002。\n"
        "- 少量计数、顺序、概数和固定表达保留自然中文，例如两家公司、四款车型、第二个、"
        "五年之后、三到四年、三四百、一两次、一半、一度、一块来讨论。逐位读出的"
        "年份/编号才合并为数字；不能把概数三四百算成3400。已有合理的中文不必强改。\n"
        "numeric_format 的 source/target 包含完整数字表达和紧邻单位，不逐字拆补丁，"
        "不把车型/品牌音译混入数字类型。上下文不足以确定是金额、计数还是词语时保留原样。",
    ).replace(
        "且当前句确实指同一对象时，用 entity 修复，并声明证据来源。",
        "且当前句确实指同一对象时，用 entity 修复，并声明证据来源。"
        "节目说明/署名/同集原文使用 episode_context，核验材料使用 verified_context；"
        "show_notes 是输入字段名，不是 evidence 枚举值。",
    ),
    user_template=_TRANSCRIPT_CLEANUP_V6.user_template,
    constraints=_TRANSCRIPT_CLEANUP_V6.constraints,
    changelog=(
        "v8: format complete numeric expressions; retain colloquial amounts and natural counts."
    ),
)

# Two real-source repeats verified V8's number notation; V6/V7 remain replayable.
_TRANSCRIPT_CLEANUP = _TRANSCRIPT_CLEANUP_V8
