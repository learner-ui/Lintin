import Foundation

/// Production pypinyin NORMAL/first-pronunciation with strict forward longest
/// phrase matching. Scope is exactly the existing 2–6 Han-character repair gate.
enum TranscriptCleanupPhonetics {
    private struct Dictionary: Decodable {
        let version: String
        let characters: [String:String]
        let phrases: [String:[String]]
    }
    private static let dictionary: Result<Dictionary,Error> = Result {
        guard let url = Bundle.module.url(forResource:"Pinyin",withExtension:"json",subdirectory:"TranscriptCleanup") else { throw CocoaError(.fileNoSuchFile) }
        return try JSONDecoder().decode(Dictionary.self,from:Data(contentsOf:url))
    }
    static func supported(_ source: String, _ target: String) throws -> Bool {
        let a = Array(source.unicodeScalars), b = Array(target.unicodeScalars)
        guard (2...6).contains(a.count), a.count == b.count,
              (a+b).allSatisfy({ (0x3400...0x4DBF).contains($0.value) || (0x4E00...0x9FFF).contains($0.value) }) else { return false }
        let data = try dictionary.get()
        func syllables(_ values: [Unicode.Scalar]) -> [String] {
            var result: [String] = [], index = 0
            while index < values.count {
                var matched = false
                if values.count-index >= 2 {
                    for length in stride(from:values.count-index,through:2,by:-1) {
                        let word = String(String.UnicodeScalarView(values[index..<index+length]))
                        if let pinyin = data.phrases[word] { result += pinyin;index += length;matched = true;break }
                    }
                }
                if !matched { let c = String(values[index]);result.append(data.characters[c] ?? c);index += 1 }
            }
            return result
        }
        let left = syllables(a), right = syllables(b)
        guard left.count == right.count else { return false }
        let different = zip(left,right).filter { $0 != $1 }
        if different.isEmpty { return true }
        guard different.count == 1 else { return false }
        let (x,y) = different[0]
        return (x.hasSuffix("g") ? String(x.dropLast()) : x) == (y.hasSuffix("g") ? String(y.dropLast()) : y)
            && (x.hasSuffix("ng") || y.hasSuffix("ng"))
    }
}
