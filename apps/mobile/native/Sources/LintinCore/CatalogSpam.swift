import Foundation

/// Desktop `discovery/catalog_spam.py`: Apple's hk/tw/us storefronts list adverts for buying
/// followers, plays or likes as "podcasts" (the pitch as both title and author, a site domain,
/// five filler episodes). They match ordinary Chinese queries such as 资讯, so directory results
/// drop them before ranking. Verdicts are pinned to the Python rules by `CatalogSpamParity.json`.
enum CatalogSpam {
    // An ASCII site name inside CJK text; CJK letters count as word characters, so \b cannot delimit it.
    private static let domain = try! NSRegularExpression(pattern:
        "(?<![a-z0-9.\\-])[a-z0-9][a-z0-9\\-]{0,40}\\."
        + "(?:top|cc|com|cn|net|xyz|vip|club|shop|site|online|ink|fun|icu|cyou|life|pro|info|"
        + "me|io|co|tv|cloud|store|link|live|work|bio|wang|ltd|biz|asia|today|space|website|tech)"
        + "(?![a-z0-9\\-])")

    // Terms that sell engagement; a real title rarely uses more than one or two of them.
    static let strong = [
        "下单", "买粉", "涨粉", "吸粉", "刷粉", "刷量", "刷赞", "代刷", "点赞", "赞藏", "引流",
        "代运营", "起号", "权重", "拉升", "暴涨", "一站式", "注册地址", "官网入口", "客服在线",
        "包售后", "秒到", "卡盟", "播放量", "阅读量", "浏览量", "收藏量", "收藏总量", "完播率",
        "自助", "mcn", "百家号", "头条号", "车家号",
    ]
    static let weak = [
        "粉丝", "流量", "官网", "入口", "达人", "媒介", "业务", "运营", "账号", "自媒体",
        "视频号", "小红书", "抖音", "快手", "公众号", "矩阵", "批量", "平台", "提升", "数据",
        "曝光", "推流", "投流", "冷启动", "展现量", "场观", "爆款", "撬动", "引爆", "破圈",
        "人气", "真人粉", "购买", "补量", "公域", "私域", "变现", "种草", "涨赞",
    ]
    // Traditional forms seen in the hk/tw storefronts map onto the simplified vocabulary.
    private static let traditional: [Character: Character] = [
        "單": "单", "買": "买", "漲": "涨", "絲": "丝", "讚": "赞", "贊": "赞", "運": "运",
        "營": "营", "號": "号", "權": "权", "網": "网", "註": "注", "冊": "册",
        "後": "后", "閱": "阅", "讀": "读", "瀏": "浏", "覽": "览", "總": "总", "達": "达",
        "業": "业", "務": "务", "帳": "账", "賬": "账", "體": "体", "視": "视", "頻": "频",
        "紅": "红", "書": "书", "眾": "众", "陣": "阵", "臺": "台", "點": "点", "車": "车",
        "數": "数", "據": "据", "質": "质", "優": "优", "價": "价", "級": "级",
    ]
    // Python `str.isalnum`: letters and numbers, not combining marks.
    private static let alnum: Set<Unicode.GeneralCategory> = [
        .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
        .decimalNumber, .letterNumber, .otherNumber,
    ]

    static func fold(_ value: String?) -> String {
        String((value ?? "").precomposedStringWithCompatibilityMapping.lowercased().map { traditional[$0] ?? $0 })
    }

    static func compact(_ value: String) -> String {
        String(String.UnicodeScalarView(value.unicodeScalars.filter { alnum.contains($0.properties.generalCategory) }))
    }

    static func promoScore(_ text: String?) -> Int {
        let folded = compact(fold(text))
        return 2 * strong.filter { folded.contains($0) }.count + weak.filter { folded.contains($0) }.count
    }

    static func hasSiteDomain(_ text: String?) -> Bool {
        let folded = fold(text)
        return domain.firstMatch(in: folded, range: NSRange(folded.startIndex..., in: folded)) != nil
    }

    /// Length of a title the author field repeats; "Stella 聊星事…" by "Stella" is a host's name, not an echo.
    static func echoLength(title: String, author: String?) -> Int {
        let name = compact(fold(title)), by = compact(fold(author))
        let nameCount = name.unicodeScalars.count, byCount = by.unicodeScalars.count
        let covers = by.hasPrefix(name) || (name.hasPrefix(by) && Double(byCount) >= 0.8 * Double(nameCount))
        return byCount > 0 && covers ? nameCount : 0
    }

    static func cjkShare(_ text: String) -> Double {
        let letters = compact(text).unicodeScalars
        guard !letters.isEmpty else { return 0 }
        return Double(letters.filter { (0x3400...0x9FFF).contains($0.value) }.count) / Double(letters.count)
    }

    static func isSpamPodcast(title: String?, author: String? = nil, episodeCount: Int? = nil) -> Bool {
        let text = "\(title ?? "") \(author ?? "")"
        let score = promoScore(text), site = hasSiteDomain(text), echo = echoLength(title: title ?? "", author: author)
        let fewEpisodes = episodeCount.map { $0 <= 10 } ?? false
        return (site && (score >= 2 || echo >= 12))
            || (echo >= 12 && score >= 3)
            // A sentence-long name repeated as author over a handful of filler episodes. Many
            // English publishers name the author after the show, so the bare echo needs CJK text.
            || (echo >= 20 && fewEpisodes && score >= 1)
            || (echo >= 24 && (episodeCount.map { $0 <= 5 } ?? false) && cjkShare(title ?? "") >= 0.6)
            || score >= 6
    }

    /// Episode results carry no author, so the show name and episode title are read together.
    static func isSpamEpisode(title: String?, podcastTitle: String?) -> Bool {
        isSpamPodcast(title: podcastTitle) || isSpamPodcast(title: "\(podcastTitle ?? "") \(title ?? "")")
    }
}
