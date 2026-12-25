"""Source-language constraints shared by prompt task owners."""

from __future__ import annotations


def transcript_cleanup_language_instructions(language: str) -> str:
    """Return conservative cleanup rules for the detected source language."""

    if language == "en":
        return (
            "当前逐字稿主要为英文。保留英文原词、大小写、缩写、人名、品牌和产品名；"
            "不要翻译成中文。按照英文语义在自然停顿和完整句结束处补充句号、问号、"
            "感叹号或逗号，避免把多个独立句连成一个无标点长句。只修正有证据的拼写、"
            "词间断裂和明显 ASR 错词；英文姓名必须结合节目说明和同一批上下文核对。"
        )
    return (
        "当前逐字稿主要为中文。保留中文口语、语气词和重复，不翻译或缩写；按照自然"
        "语气停顿和完整语义补充中文逗号、句号、问号、感叹号，避免把多句话连成一个"
        "无标点长句。数字只做等值格式化；品牌、机构、人名和技术名词必须结合节目"
        "说明及整期上下文核对，不确定时保留原文并提交候选。"
    )


def episode_knowledge_language_instructions(language: str) -> str:
    """Keep generated knowledge in the episode's source language by default."""

    if language == "en":
        return (
            "本集逐字稿主要为英文。summary、takeaways、outline、mindmap、keywords、"
            "highlights、qa 和 coverage 的可读文本全部使用英文；不要把英文内容翻译成中文。"
            "保留节目中出现的英文人名、品牌、产品、机构和技术术语原文，除非逐字稿本身"
            "明确给出另一种名称。翻译只在用户主动触发整集翻译时进行。"
        )
    return (
        "本集逐字稿主要为中文。summary、takeaways、outline、mindmap、keywords、"
        "highlights、qa 和 coverage 使用自然、凝练的中文；保留英文品牌、人名和技术"
        "术语的原文拼写，不要将它们按读音臆写成新的词。"
    )
