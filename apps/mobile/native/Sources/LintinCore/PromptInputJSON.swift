import Foundation

/// Byte-compatible with Python `json.dumps(value, ensure_ascii=False[, sort_keys=True])` for the
/// value shapes the Clip prompts send: ordered objects, arrays, strings, integers, doubles, bools
/// and null. Keeps prompt inputs identical to the desktop task owner; not a general JSON library.
indirect enum PromptInputJSON: Equatable {
    case object([(String, PromptInputJSON)])
    case array([PromptInputJSON])
    case string(String)
    case integer(Int)
    case number(Double)
    case bool(Bool)
    case null

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.encoded(sortKeys: true) == rhs.encoded(sortKeys: true) }

    /// `compact` is `separators=(",", ":")`, as desktop whole-episode translation sends.
    func encoded(sortKeys: Bool = false, compact: Bool = false) -> String {
        var output = ""
        write(into: &output, sortKeys: sortKeys, compact: compact)
        return output
    }

    private func write(into output: inout String, sortKeys: Bool, compact: Bool) {
        let item = compact ? "," : ", ", key = compact ? ":" : ": "
        switch self {
        case let .object(pairs):
            output += "{"
            let ordered = sortKeys ? pairs.sorted { $0.0.unicodeScalars.lexicographicallyPrecedes($1.0.unicodeScalars) } : pairs
            for (index, pair) in ordered.enumerated() {
                if index > 0 { output += item }
                Self.writeString(pair.0, into: &output)
                output += key
                pair.1.write(into: &output, sortKeys: sortKeys, compact: compact)
            }
            output += "}"
        case let .array(values):
            output += "["
            for (index, value) in values.enumerated() {
                if index > 0 { output += item }
                value.write(into: &output, sortKeys: sortKeys, compact: compact)
            }
            output += "]"
        case let .string(value): Self.writeString(value, into: &output)
        case let .integer(value): output += String(value)
        case let .number(value): output += Self.pythonRepr(value)
        case let .bool(value): output += value ? "true" : "false"
        case .null: output += "null"
        }
    }

    /// Python float repr: shortest round-trip digits, `.0` for integral values, `1e+16` style exponents.
    static func pythonRepr(_ value: Double) -> String {
        precondition(value.isFinite, "prompt inputs reject non-finite numbers before encoding")
        return value.description
    }

    private static func writeString(_ value: String, into output: inout String) {
        output += "\""
        for scalar in value.unicodeScalars {
            switch scalar.value {
            case 0x22: output += "\\\""
            case 0x5C: output += "\\\\"
            case 0x0A: output += "\\n"
            case 0x0D: output += "\\r"
            case 0x09: output += "\\t"
            case 0x08: output += "\\b"
            case 0x0C: output += "\\f"
            case 0..<0x20: output += String(format: "\\u%04x", scalar.value)
            default: output.unicodeScalars.append(scalar)
            }
        }
        output += "\""
    }
}

extension PromptInputJSON {
    /// Parse stored JSON keeping object key order (Python `json.loads` dicts), integers vs floats, and escapes.
    static func parse(_ text: String) throws -> PromptInputJSON {
        var parser = Parser(scalars: Array(text.unicodeScalars))
        let value = try parser.value()
        parser.skipSpace()
        guard parser.index == parser.scalars.count else { throw LibraryDatabaseError.invalidInput }
        return value
    }

    subscript(key: String) -> PromptInputJSON? {
        guard case let .object(pairs) = self else { return nil }
        return pairs.last { $0.0 == key }?.1
    }

    /// Python truthiness for the `value or default` idiom.
    var isTruthy: Bool {
        switch self {
        case let .object(pairs): return !pairs.isEmpty
        case let .array(values): return !values.isEmpty
        case let .string(value): return !value.isEmpty
        case let .integer(value): return value != 0
        case let .number(value): return value != 0
        case let .bool(value): return value
        case .null: return false
        }
    }

    private struct Parser {
        let scalars: [Unicode.Scalar]
        var index = 0
        mutating func skipSpace() { while index < scalars.count, [" ", "\n", "\r", "\t"].contains(scalars[index]) { index += 1 } }
        mutating func expect(_ literal: String) throws {
            for scalar in literal.unicodeScalars {
                guard index < scalars.count, scalars[index] == scalar else { throw LibraryDatabaseError.invalidInput }
                index += 1
            }
        }
        mutating func value() throws -> PromptInputJSON {
            skipSpace()
            guard index < scalars.count else { throw LibraryDatabaseError.invalidInput }
            switch scalars[index] {
            case "{":
                index += 1; var pairs: [(String, PromptInputJSON)] = []
                skipSpace()
                if index < scalars.count, scalars[index] == "}" { index += 1; return .object(pairs) }
                while true {
                    skipSpace(); let key = try string(); skipSpace(); try expect(":")
                    pairs.append((key, try value())); skipSpace()
                    guard index < scalars.count else { throw LibraryDatabaseError.invalidInput }
                    if scalars[index] == "," { index += 1; continue }
                    try expect("}"); return .object(pairs)
                }
            case "[":
                index += 1; var values: [PromptInputJSON] = []
                skipSpace()
                if index < scalars.count, scalars[index] == "]" { index += 1; return .array(values) }
                while true {
                    values.append(try value()); skipSpace()
                    guard index < scalars.count else { throw LibraryDatabaseError.invalidInput }
                    if scalars[index] == "," { index += 1; continue }
                    try expect("]"); return .array(values)
                }
            case "\"": return .string(try string())
            case "t": try expect("true"); return .bool(true)
            case "f": try expect("false"); return .bool(false)
            case "n": try expect("null"); return .null
            default:
                let start = index
                while index < scalars.count, "+-0123456789.eE".unicodeScalars.contains(scalars[index]) { index += 1 }
                let token = String(String.UnicodeScalarView(scalars[start..<index]))
                if token.allSatisfy({ $0 == "-" || $0.isNumber }), let integer = Int(token) { return .integer(integer) }
                guard let number = Double(token), number.isFinite else { throw LibraryDatabaseError.invalidInput }
                return .number(number)
            }
        }
        mutating func string() throws -> String {
            try expect("\"")
            var result = String.UnicodeScalarView()
            while index < scalars.count {
                let scalar = scalars[index]; index += 1
                if scalar == "\"" { return String(result) }
                guard scalar == "\\" else { result.append(scalar); continue }
                guard index < scalars.count else { break }
                let escape = scalars[index]; index += 1
                switch escape {
                case "\"": result.append("\""); case "\\": result.append("\\"); case "/": result.append("/")
                case "b": result.append("\u{08}"); case "f": result.append("\u{0C}"); case "n": result.append("\n")
                case "r": result.append("\r"); case "t": result.append("\t")
                case "u":
                    var code = try hex()
                    if (0xD800...0xDBFF).contains(code), index + 1 < scalars.count, scalars[index] == "\\", scalars[index + 1] == "u" {
                        index += 2
                        let low = try hex()
                        code = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00)
                    }
                    guard let decoded = Unicode.Scalar(code) else { throw LibraryDatabaseError.invalidInput }
                    result.append(decoded)
                default: throw LibraryDatabaseError.invalidInput
                }
            }
            throw LibraryDatabaseError.invalidInput
        }
        mutating func hex() throws -> UInt32 {
            guard index + 4 <= scalars.count, let code = UInt32(String(String.UnicodeScalarView(scalars[index..<index + 4])), radix: 16) else {
                throw LibraryDatabaseError.invalidInput
            }
            index += 4
            return code
        }
    }
}
