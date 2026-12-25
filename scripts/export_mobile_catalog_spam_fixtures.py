"""Labelled directory-spam samples with the Python verdicts the iOS port must reproduce.

Titles are verbatim Apple Search results (cn/hk/tw/us, 2026-10-26) for ordinary queries such as
资讯, 流量 and 小红书; no user data. Each case carries the human label, so drift in either the
rules or the samples fails here before the Swift parity test runs.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

from podcast_news_lab.discovery.catalog_spam import (
    has_site_domain,
    is_spam_episode,
    is_spam_podcast,
    promo_score,
)

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "src/podcast_news_lab/discovery/catalog_spam.py"
TARGET = ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources/CatalogSpamParity.json"

# fmt: off
SPAM_PODCASTS = [
    # (title, author, trackCount): the author repeats the pitch over five filler episodes.
    ("资讯图文访客引流运营干货 98kk.top 产出大众向深度资讯稿件实现流量提升拉高搜狐自媒体文章",
     "资讯图文访客引流运营干货 98kk.top 产出大众向深度资讯稿件实现流量提升拉高搜狐自媒体文章阅读浏览人次", 5),  # noqa: E501
    ("暴涨今日头条资讯文章收藏总量推荐选择国际版入口 kol666.com 顺畅拉升今日头条收藏权重",
     "暴涨今日头条资讯文章收藏总量推荐选择国际版入口 kol666.com 顺畅拉升今日头条收藏权重", 5),
    ("资讯热度长效升温，搭载在线全自动下单提升德庆资讯内容点赞数据",
     "资讯热度长效升温，搭载在线全自动下单提升德庆资讯内容点赞数据", 5),
    ("流量提升依托德庆资讯阅读播放量运营方案拓宽地方资讯账号长效流量渠道",
     "流量提升依托德庆资讯阅读播放量运营方案拓宽地方资讯账号长效流量渠道", 5),
    ("车家号视频播放惨淡？用播放数据打底，开启汽车资讯流量爆量大门！",
     "车家号视频播放惨淡？用播放数据打底，开启汽车资讯流量爆量大门！", 5),
    ("头条展现量高效突破实战：全面解析如何通过多维算法优化让资讯图文顺利跨越冷启动天花板",
     "头条展现量高效突破实战：全面解析如何通过多维算法优化让资讯图文顺利跨越冷启动天花板", 5),
    ("激发社区情感共鸣，在网易新闻评论赞的观点碰撞中彰显深度内容价值",
     "激发社区情感共鸣，在网易新闻评论赞的观点碰撞中彰显深度内容价值", 5),
    ("虾皮shopee联播网 买粉丝购物网 买播放量 千川抖音 B站 小红书 流量购买平台",
     "虾皮shopee联播网 买粉丝购物网", 22),
    ("神剪輯没人转發擴散？哔哩分享基數補量營造瘋傳感，引算法判定具傳播力帶動流量提升",
     "神剪輯没人转發擴散？哔哩分享基數補量營造瘋傳感，引算法判定具傳播力帶動流量提升", 5),
    ("小红书笔记点赞破局之道 国际版入口 4web3.cc 教你玩转互动率与算法推荐",
     "小红书笔记点赞破局之道 国际版入口 4web3.cc 教你玩转互动率与算法推荐", 5),
    ("多账号矩阵批量运营完整方案，适配小红书 TikTok 资讯汽车，轻松实现整体流量提升",
     "多账号矩阵批量运营完整方案，适配小红书 TikTok 资讯汽车，轻松实现整体流量提升", 5),
]
REAL_PODCASTS = [
    ("资讯早7点", "王子Wz", 434),
    ("一点资讯", "一点资讯", 2000),
    ("AI日报头条｜大语言模型精选人工智能资讯", "AI布正经", 224),
    ("《Stella 聊星事》｜文組跨足科技業 · 海外業務與職場底氣養成", "Stella", 4),
    ("Radio Taiwan International", "Radio Taiwan International", 5),
    ("INSIDER'S GUIDE TO ENERGY PODCAST", "INSIDER'S GUIDE TO ENERGY PODCAST", 1),
    # Real shows about marketing keep their few promotional words.
    ("《小红书运营实战一本通》", "一个电商运营", 1),
    ("抖音短视频运营丨从入门到精通", "声控猫猫", 24),
    ("2024 -2025抖音快手播放量破亿爆火音乐歌曲", "月月小柚", 418),
    ("李芳：直播|短视频|音频|图文|4大变现趋势", "李芳_流量思维", 49),
    ("王冲—商业整合资源-流量变现-新媒体渠道开发", "商业圈子", 14),
    ("Lex Fridman Podcast", "Lex Fridman", 480),
]
SPAM_EPISODES = [
    # (episode title, show title): episode results carry no author.
    ("认知觉醒密码 1v1.cc 打破思维茧房实现个人阶层跃升的高维思考模型",
     "爆款文案心理学 aigc9.cc 巧用情绪触发与认知不对称引爆全网流量红利"),
    ("精准流量提升，轻松跨越营销瓶颈并实现快速的流量突破",
     "全自动下单，流量提升新方式，一站式解决流量问题并高效提升曝光"),
]
REAL_EPISODES = [
    ("0709 台风\"巴威\"可能正面登陆、13周岁女孩可免费接种双价HPV疫苗、哈兰德粉丝量超挪威全国人口",
     "资讯早7点"),
    ("E255 从「大结果」到「大红果」：你还相信越努力越幸运吗？", "知行小酒馆"),
]
# fmt: on


def build_fixture():
    podcasts = [
        {
            "title": title,
            "author": author,
            "episode_count": count,
            "label": label,
            "spam": is_spam_podcast(title, author, count),
            "promo_score": promo_score(f"{title} {author}"),
            "site_domain": has_site_domain(f"{title} {author}"),
        }
        for label, samples in (("spam", SPAM_PODCASTS), ("real", REAL_PODCASTS))
        for title, author, count in samples
    ]
    episodes = [
        {
            "title": title,
            "podcast_title": podcast_title,
            "label": label,
            "spam": is_spam_episode(title, podcast_title),
        }
        for label, samples in (("spam", SPAM_EPISODES), ("real", REAL_EPISODES))
        for title, podcast_title in samples
    ]
    for case in (*podcasts, *episodes):
        assert case["spam"] == (case["label"] == "spam"), case["title"]
    return {
        "source": SOURCE,
        "source_sha256": hashlib.sha256((ROOT / SOURCE).read_bytes()).hexdigest(),
        "podcasts": podcasts,
        "episodes": episodes,
    }


def fixture_bytes():
    return (
        json.dumps(build_fixture(), ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False)
        + "\n"
    ).encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    payload = fixture_bytes()
    if args.check:
        if not TARGET.exists() or TARGET.read_bytes() != payload:
            raise SystemExit(
                "Catalog spam fixture drift; regenerate and review Python/Swift parity"
            )
    else:
        TARGET.parent.mkdir(parents=True, exist_ok=True)
        TARGET.write_bytes(payload)
    fixture = build_fixture()
    print(
        f"Catalog spam fixtures verified: {len(fixture['podcasts'])} podcasts, "
        f"{len(fixture['episodes'])} episodes"
    )


if __name__ == "__main__":
    main()
