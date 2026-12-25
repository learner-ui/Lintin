import Foundation
import AVFoundation

/// Only numeric codes from known domains leave the player. NSError userInfo may
/// contain signed URLs or provider text and is never copied into diagnostics.
public struct PlaybackFailure: Codable, Sendable, Equatable {
    public struct Code: Codable, Sendable, Equatable {
        public enum Domain: String, Codable, Sendable { case url, avFoundation, osStatus, other }
        public let domain: Domain
        public let code: Int
    }
    public let codes: [Code]
    private static let transientCodes = [URLError.networkConnectionLost.rawValue, URLError.timedOut.rawValue]
    public var networkCode: Int? {
        // AVFoundation can wrap -1005 in NSURLErrorUnknown (-1). Inspect the
        // underlying chain instead of letting that wrapper hide recovery.
        (codes.first { $0.domain == .url && Self.transientCodes.contains($0.code) }
            ?? codes.first { $0.domain == .url })?.code
    }
    var transient: Bool { networkCode.map(Self.transientCodes.contains) ?? false }

    init(_ error: Error?) {
        var current = error as NSError?, result: [Code] = []
        var seen: Set<ObjectIdentifier> = []
        while let value = current, result.count < 4, seen.insert(ObjectIdentifier(value)).inserted {
            let domain: Code.Domain
            switch value.domain {
            case NSURLErrorDomain: domain = .url
            case AVFoundationErrorDomain: domain = .avFoundation
            case NSOSStatusErrorDomain: domain = .osStatus
            default: domain = .other
            }
            result.append(.init(domain: domain, code: value.code))
            current = value.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        codes = result
    }
}
