"""Reject engagement-selling spam that public podcast directories index as "podcasts".

Apple's hk/tw/us storefronts carry shows whose name is an advert for buying followers, plays
or likes ("…下单平台 24h1v1.cc 百家号百粉…"), usually with the same text as author, a site
domain and five filler episodes. They match ordinary Chinese queries such as 资讯, so search
must drop them before ranking. The rule combines independent signals so that a real show
about marketing ("小红书运营：如何涨粉") is kept. Nothing here performs I/O.
"""

from __future__ import annotations

import re
import unicodedata

# An ASCII site name inside CJK text; CJK letters count as \\w, so \\b cannot delimit it.
_DOMAIN = re.compile(
    r"(?<![a-z0-9.\-])[a-z0-9][a-z0-9\-]{0,40}\."
    r"(?:top|cc|com|cn|net|xyz|vip|club|shop|site|online|ink|fun|icu|cyou|life|pro|info|"
    r"me|io|co|tv|cloud|store|link|live|work|bio|wang|ltd|biz|asia|today|space|website|tech)"
    r"(?![a-z0-9\-])"
)

# fmt: off
# Terms that sell engagement; a real title rarely uses more than one or two of them.
_STRONG = (
    "下单", "买粉", "涨粉", "吸粉", "刷粉", "刷量", "刷赞", "代刷", "点赞", "赞藏", "引流",
    "代运营", "起号", "权重", "拉升", "暴涨", "一站式", "注册地址", "官网入口", "客服在线",
    "包售后", "秒到", "卡盟", "播放量", "阅读量", "浏览量", "收藏量", "收藏总量", "完播率",
    "自助", "mcn", "百家号", "头条号", "车家号",
)
_WEAK = (
    "粉丝", "流量", "官网", "入口", "达人", "媒介", "业务", "运营", "账号", "自媒体",
    "视频号", "小红书", "抖音", "快手", "公众号", "矩阵", "批量", "平台", "提升", "数据",
    "曝光", "推流", "投流", "冷启动", "展现量", "场观", "爆款", "撬动", "引爆", "破圈",
    "人气", "真人粉", "购买", "补量", "公域", "私域", "变现", "种草", "涨赞",
)
# Traditional forms seen in the hk/tw storefronts map onto the simplified vocabulary.
_TRADITIONAL = str.maketrans(
    {
        "單": "单", "買": "买", "漲": "涨", "絲": "丝", "讚": "赞", "贊": "赞", "運": "运",
        "營": "营", "號": "号", "權": "权", "網": "网", "註": "注", "冊": "册",
        "後": "后", "閱": "阅", "讀": "读", "瀏": "浏", "覽": "览", "總": "总", "達": "达",
        "業": "业", "務": "务", "帳": "账", "賬": "账", "體": "体", "視": "视", "頻": "频",
        "紅": "红", "書": "书", "眾": "众", "陣": "阵", "臺": "台", "點": "点", "車": "车",
        "數": "数", "據": "据", "質": "质", "優": "优", "價": "价", "級": "级",
    }
)
# fmt: on


def _fold(value: str | None) -> str:
    text = unicodedata.normalize("NFKC", value or "").casefold()
    return text.translate(_TRADITIONAL)


def _compact(value: str) -> str:
    return "".join(char for char in value if char.isalnum())


def promo_score(text: str | None) -> int:
    folded = _compact(_fold(text))
    return 2 * sum(term in folded for term in _STRONG) + sum(term in folded for term in _WEAK)


def has_site_domain(text: str | None) -> bool:
    return _DOMAIN.search(_fold(text)) is not None


def _echo_length(title: str, author: str | None) -> int:
    """Length of a title the author field repeats (spam fills both with the same pitch)."""
    name, by = _compact(_fold(title)), _compact(_fold(author))
    # "Stella 聊星事…" by "Stella" is a host's name, not an echo: the author must cover the title.
    covers = by.startswith(name) or (name.startswith(by) and len(by) >= 0.8 * len(name))
    return len(name) if by and covers else 0


def _cjk_share(text: str) -> float:
    letters = _compact(text)
    return sum("㐀" <= char <= "鿿" for char in letters) / len(letters) if letters else 0.0


def is_spam_podcast(
    title: str | None, author: str | None = None, episode_count: int | None = None
) -> bool:
    text = f"{title or ''} {author or ''}"
    score = promo_score(text)
    domain = has_site_domain(text)
    echo = _echo_length(title or "", author)
    few_episodes = episode_count is not None and episode_count <= 10
    return (
        (domain and (score >= 2 or echo >= 12))
        or (echo >= 12 and score >= 3)
        # A sentence-long name repeated as author over a handful of filler episodes. Many
        # English publishers name the author after the show, so the bare echo needs CJK text.
        or (echo >= 20 and few_episodes and score >= 1)
        or (
            echo >= 24
            and episode_count is not None
            and episode_count <= 5
            and _cjk_share(title or "") >= 0.6
        )
        or score >= 6
    )


def is_spam_episode(title: str | None, podcast_title: str | None) -> bool:
    """Episode results carry no author, so the show name and episode title are read together."""
    return is_spam_podcast(podcast_title) or is_spam_podcast(f"{podcast_title or ''} {title or ''}")
