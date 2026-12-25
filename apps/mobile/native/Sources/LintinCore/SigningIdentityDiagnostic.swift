import Foundation

/// Reads only the running app's embedded XML application identifier. This is an
/// identity diagnostic, not certificate/profile/DER or cryptographic validation.
/// Mach-O layout: SDK mach-o/loader.h (mach_header_64, LC_CODE_SIGNATURE).
/// Signature layout: https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/kern/cs_blobs.h
public enum SigningIdentityDiagnostic {
    public struct Report: Encodable, Sendable {
        let status: Status
        let bundleIdentifier: String?
        let applicationIdentifier: String?
        let matchesBundle: Bool?
        let failureAt: FailurePoint?
        let executableBytes: Int?
        let signatureBytes: Int?
        let entitlementsBytes: Int?
        let source = "embedded_xml_entitlements"
        let cryptographicSignatureVerified = false
    }
    enum Status: String, Encodable, Sendable {
        case available, unsigned, noXMLEntitlements, missingApplicationIdentifier
        case unsupportedExecutable, malformedSignature, unreadable
        case invalidApplicationIdentifier
    }
    enum FailurePoint: String, Encodable, Sendable {
        case fileRead, commandTable, commandBounds, duplicateSignatures, signatureRange
        case signatureHeader, indexTable, entitlementsRange, entitlementsMagic, propertyList, identifierFormat
    }

    public static func current() -> Report {
        let identifier = Bundle.main.bundleIdentifier
        guard let url = Bundle.main.executableURL,
              let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              size <= 256 * 1024 * 1024,
              let data = try? Data(contentsOf: url, options: .mappedIfSafe) else {
            return .init(status: .unreadable, bundleIdentifier: identifier, applicationIdentifier: nil, matchesBundle: nil,
                failureAt: .fileRead, executableBytes: nil, signatureBytes: nil, entitlementsBytes: nil)
        }
        return inspect(data, bundleIdentifier: identifier)
    }

    static func inspect(_ data: Data, bundleIdentifier: String?) -> Report {
        var signatureBytes: Int?, entitlementsBytes: Int?
        func report(_ status: Status, _ application: String? = nil, at failure: FailurePoint? = nil) -> Report {
            let signedBundle = application?.split(separator: ".", maxSplits: 1).dropFirst().first.map(String.init)
            return .init(status: status, bundleIdentifier: bundleIdentifier, applicationIdentifier: application,
                matchesBundle: signedBundle.flatMap { signed in bundleIdentifier.map { $0 == signed } },
                failureAt: failure, executableBytes: data.count, signatureBytes: signatureBytes, entitlementsBytes: entitlementsBytes)
        }
        func word(_ offset: Int, bigEndian: Bool = false) -> Int? {
            guard offset >= 0, data.count >= 4, offset <= data.count - 4 else { return nil }
            let bytes = (0..<4).map { UInt32(data[offset + $0]) }
            let v = bigEndian ? bytes[0] << 24 | bytes[1] << 16 | bytes[2] << 8 | bytes[3]
                : bytes[3] << 24 | bytes[2] << 16 | bytes[1] << 8 | bytes[0]
            return Int(v)
        }
        // Production iPhone apps are thin arm64. Do not guess inside fat, swapped
        // or truncated binaries; unknown is distinct from a confirmed unsigned app.
        guard data.count >= 32, word(0) == 0xfeedfacf else { return report(.unsupportedExecutable) }
        guard let count = word(16), let commandBytes = word(20), commandBytes <= data.count - 32,
              count <= commandBytes / 8 else { return report(.malformedSignature, at: .commandTable) }
        let commandsEnd = 32 + commandBytes
        var cursor = 32, signature: Range<Int>?
        for _ in 0..<count {
            guard cursor <= commandsEnd - 8, let command = word(cursor), let size = word(cursor + 4),
                  size >= 8, size <= commandsEnd - cursor else { return report(.malformedSignature, at: .commandBounds) }
            if command == 0x1d {
                guard signature == nil else { return report(.malformedSignature, at: .duplicateSignatures) }
                guard size >= 16, let offset = word(cursor + 8), let length = word(cursor + 12) else {
                    return report(.malformedSignature, at: .commandBounds)
                }
                signatureBytes = length
                guard offset >= commandsEnd, length >= 12, length <= 2 * 1024 * 1024,
                      offset <= data.count, length <= data.count - offset else { return report(.malformedSignature, at: .signatureRange) }
                signature = offset..<(offset + length)
            }
            cursor += size
        }
        guard cursor == commandsEnd else { return report(.malformedSignature, at: .commandTable) }
        guard let signature else { return report(.unsigned) }
        let start = signature.lowerBound
        guard word(start, bigEndian: true) == 0xfade0cc0,
              let length = word(start + 4, bigEndian: true), length >= 12, length <= signature.count,
              let count = word(start + 8, bigEndian: true), count <= (length - 12) / 8 else {
            return report(.malformedSignature, at: .signatureHeader)
        }
        var entitlements: Range<Int>?
        for index in 0..<count {
            let slot = start + 12 + index * 8
            guard let type = word(slot, bigEndian: true), let offset = word(slot + 4, bigEndian: true) else {
                return report(.malformedSignature, at: .indexTable)
            }
            // Identity inspection is not whole-signature validation. Unrelated
            // slots must not prevent reading the selected XML entitlements slot.
            guard type == 5 else { continue }
            guard offset >= 12 + count * 8, offset <= length - 8,
                  let blobLength = word(start + offset + 4, bigEndian: true),
                  blobLength >= 8, blobLength <= length - offset else { return report(.malformedSignature, at: .entitlementsRange) }
            guard entitlements == nil, word(start + offset, bigEndian: true) == 0xfade7171 else {
                return report(.malformedSignature, at: .entitlementsMagic)
            }
            entitlements = (start + offset + 8)..<(start + offset + blobLength)
            entitlementsBytes = blobLength - 8
        }
        guard let entitlements else { return report(.noXMLEntitlements) }
        var payload = data.subdata(in: entitlements)
        // Some signers include a C-string terminator/padding in the XML blob.
        // Binary plists use a trailer and must never be trimmed this way.
        if payload.starts(with: Data("<?xml".utf8)) {
            while payload.last == 0 { payload.removeLast() }
        }
        guard let root = try? PropertyListSerialization.propertyList(from: payload, format: nil),
              let values = root as? [String: Any] else { return report(.malformedSignature, at: .propertyList) }
        guard let application = values["application-identifier"] as? String else { return report(.missingApplicationIdentifier) }
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-*")
        guard !application.isEmpty, application.utf8.count <= 255, application.contains("."),
              application.unicodeScalars.allSatisfy(allowed.contains),
              !application.split(separator: ".", omittingEmptySubsequences: false).contains("") else {
            return report(.malformedSignature, at: .identifierFormat)
        }
        if application.contains("*") { return report(.invalidApplicationIdentifier, application, at: .identifierFormat) }
        return report(.available, application)
    }
}
