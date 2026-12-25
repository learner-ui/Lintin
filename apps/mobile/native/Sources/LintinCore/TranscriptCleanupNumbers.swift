import Foundation

/// The production transcript_cleanup_rules numeric grammar, not a rewrite of ASR evidence.
/// Decimal strings retain exact large integers and spoken omitted units without Double rounding.
enum TranscriptCleanupNumbers {
    static let han = #"\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af"#
    static let digits = "零〇一二两三四五六七八九幺"
    private static let values: [Character: Int] = ["零":0,"〇":0,"一":1,"幺":1,"二":2,"两":2,"三":3,"四":4,"五":5,"六":6,"七":7,"八":8,"九":9]
    static let approximate = #"(?:一两|二三|两三|三四|三五|四五|五六|六七|七八|八九)[十百千万亿]*"#
    static let elided = #".+[百千万亿][一二两三四五六七八九幺1-9]"#
    static let pattern: String = {
        let n = #"[零〇一二两三四五六七八九幺十百千万亿0-9]+(?:[点.][零〇一二两三四五六七八九幺0-9]+)?"#
        let body = n + #"(?:(?:\s*[十百千万亿])(?:\s*"# + n + #")?|(?<=[十百千万亿])\s+"# + n + #")*"#
        return #"(?:百分之)?"# + body + #"(?:(?:\s*[块元毛角]\s*[零〇一二两三四五六七八九幺0-9]+)+(?:\s*[毛角分])?)?"#
    }()
    static func matches(_ pattern: String, _ value: String) -> [String] {
        let regex = try! NSRegularExpression(pattern: pattern), ns = value as NSString
        return regex.matches(in: value, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range) }
    }
    static func has(_ pattern: String, _ text: String) -> Bool { !matches(pattern, text).isEmpty }
    static func full(_ pattern: String, _ text: String) -> Bool { has("\\A(?:" + pattern + ")\\z", text) }
    static func replace(_ pattern: String, _ text: String, _ template: String) -> String {
        let re = try! NSRegularExpression(pattern: pattern)
        return re.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: template)
    }
    static func transform(_ pattern: String, _ text: String, _ body: (String, String, String) -> String) -> String {
        let re = try! NSRegularExpression(pattern: pattern), ns = text as NSString
        var output = "", cursor = 0
        for m in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            output += ns.substring(with: NSRange(location: cursor, length: m.range.location - cursor))
            output += body(ns.substring(with: m.range), ns.substring(to: m.range.location), ns.substring(from: NSMaxRange(m.range)))
            cursor = NSMaxRange(m.range)
        }
        return output + ns.substring(from: cursor)
    }
    static func compact(_ text: String) -> String { replace(#"\s+"#, text, "") }
    private static func integer(_ text: String) -> String { let s = text.drop(while: { $0 == "0" }); return s.isEmpty ? "0" : String(s) }
    private static func plus(_ left: String, _ right: String) -> String {
        let a = Array(left.utf8.reversed()), b = Array(right.utf8.reversed())
        var carry = 0, result: [UInt8] = []
        for i in 0..<max(a.count,b.count) { let n = (i < a.count ? Int(a[i])-48 : 0) + (i < b.count ? Int(b[i])-48 : 0) + carry; result.append(UInt8(n%10)+48); carry = n/10 }
        if carry > 0 { result.append(UInt8(carry)+48) }; return integer(String(bytes: result.reversed(), encoding: .utf8)!)
    }
    private static func shifted(_ text: String, places: Int) -> String {
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        let coefficient = String(parts[0]) + (parts.count == 2 ? String(parts[1]) : "")
        let scale = (parts.count == 2 ? parts[1].count : 0) - places
        if scale <= 0 { return integer(coefficient + String(repeating: "0", count: -scale)) }
        let padded = String(repeating: "0", count: max(0,scale + 1 - coefficient.count)) + coefficient
        let cut = padded.index(padded.endIndex, offsetBy: -scale)
        return integer(String(padded[..<cut])) + "." + padded[cut...]
    }
    static func canonical(_ number: String) -> String {
        guard number.contains(".") else { return integer(number) }
        var result = number
        while result.last == "0" { result.removeLast() }; if result.last == "." { result.removeLast() }; return result
    }
    static func parse(_ source: String) -> String? {
        let value = compact(source.hasPrefix("百分之") ? String(source.dropFirst(3)) : source)
        guard !value.isEmpty, !full(approximate,value), !full(elided,value) else { return nil }
        if full(#"[0-9]+(?:\.[0-9]+)?"#,value) {
            let p = value.split(separator: ".", omittingEmptySubsequences: false)
            return integer(String(p[0])) + (p.count == 2 ? "." + p[1] : "")
        }
        if let last = value.last, last == "万" || last == "亿", has(#"[点.\d]"#,String(value.dropLast())) {
            return parse(String(value.dropLast())).map { base in
                let result = shifted(base, places: last == "万" ? 4 : 8)
                guard let point = base.firstIndex(of: ".") else { return result }
                let scale = base.distance(from: base.index(after: point), to: base.endIndex)
                let existing = result.split(separator: ".").dropFirst().first?.count ?? 0
                return result + (existing == 0 ? "." : "") + String(repeating: "0", count: scale - existing)
            }
        }
        if let index = value.firstIndex(where: { $0 == "点" || $0 == "." }) {
            let whole = String(value[..<index]), fraction = String(value[value.index(after:index)...])
            guard let n = whole.isEmpty ? "0" : parse(whole), !fraction.isEmpty, fraction.allSatisfy({ values[$0] != nil || ("0"..."9").contains(String($0)) }) else { return nil }
            return n + "." + fraction.map { values[$0].map(String.init) ?? String($0) }.joined()
        }
        if value.allSatisfy({ values[$0] != nil }) { return integer(value.map { String(values[$0]!) }.joined()) }
        let units: [Character:Int] = ["十":1,"百":2,"千":3,"万":4,"亿":8]
        var total = "0", section = "0", number = "0"
        for c in value {
            if let n = values[c] { number = String(n) }
            else if let power = units[c] {
                if power >= 4 {
                    section = plus(section,number);if section == "0" { section = "1" }
                    total = power == 4 ? plus(total,shifted(section,places:4)) : shifted(plus(total,section),places:8);section = "0"
                } else { section = plus(section,shifted(number == "0" ? "1" : number,places:power)) }
                number = "0"
            } else { return nil }
        }
        return plus(plus(total,section),number)
    }
    static func spoken(_ token: String) -> String? {
        let text = compact(token)
        guard has("[块元毛角]",text) || full(elided,text) else { return nil }
        var result = "", pending = ""
        for c in text {
            if "百千万亿块元毛角分".contains(c) {
                if !pending.isEmpty { guard let n = parse(pending) else { return nil };result += n;pending = "" };result.append(c)
            } else { pending.append(c) }
        }
        if !pending.isEmpty { guard let n = parse(pending) else { return nil };result += n }
        return result
    }
    static func lossless(_ source: String, _ target: String) -> Bool {
        func project(_ text: String) -> String {
            compact(transform(pattern, KnowledgeHighlightText.normalize(text)) { token,_,_ in
                if let n = spoken(token) { return "<spoken:" + n + ">" }
                guard let n = parse(token) else { return token }
                return "<" + canonical(n) + ">" + (token.hasPrefix("百分之") ? "%" : "")
            })
        }
        return has(pattern,source) && KnowledgeTextContract.equal(project(source),project(target))
    }
    static func format(_ value: String) -> (String, [[String: Any]]) {
        let source = KnowledgeHighlightText.normalize(value);var changes: [[String:Any]] = []
        var formatted = transform(pattern,source) { token,before,after in
            let text = compact(token), following = KnowledgeTextContract.trim(after), preceding = KnowledgeTextContract.trim(before)
            if ["万一","万千","千千万万"].contains(text) || full(approximate,text) { return token }
            if text == "千万" && !has("^[元美元人家头吨辆]",following) { return token }
            if ["第","星期","礼拜"].contains(where: preceding.hasSuffix) { return token }
            if !has("["+digits+"点]|百分之",text) && has(#"\d"#,text) { return token }
            if text.unicodeScalars.count == 1 {
                let calendar = has("^(?:月|日|号)",following)
                let money = has("^[元块毛角](?:钱|人民币|左右|多|以上|以下|上下|起|整|和|到|[，。；、！？,.!?]|$)",following)
                let quantity = has("^(?:倍|度|公里|公斤|毫升|秒)",following)
                if !(calendar || money || quantity) || (["一","两"].contains(text) && !calendar) { return token }
            }
            var target: String
            if let n = spoken(text) { target = n }
            else {
                guard let n = parse(text) else { return token };target = n
                if text.hasSuffix("万") || text.hasSuffix("亿") { target = canonical(shifted(n,places:text.hasSuffix("万") ? -4 : -8)) + " " + String(text.last!) }
                if text.hasPrefix("百分之") { target += "%" }
            }
            target = replace("(?<=["+han+"])(?=\\d)|(?<=\\d)(?=["+han+"])",target," ")
            guard !KnowledgeTextContract.equal(target,token), lossless(token,target) else { return token }
            changes.append(["source":token,"target":target,"type":"numeric_format","confidence":1.0,"evidence":"deterministic_rule"])
            return target
        }
        formatted = replace("(?<=["+han+"])(?=\\d)|(?<=\\d)(?=["+han+"])",formatted," ")
        let replayed = TranscriptCleanupText.replay(source, changes)
        if !changes.isEmpty && (replayed == nil || compact(replayed!) != compact(formatted)) {
            changes = [["source":source,"target":formatted,"type":"numeric_format","confidence":1.0,"evidence":"deterministic_rule"]]
        }
        return (formatted,changes)
    }
}
