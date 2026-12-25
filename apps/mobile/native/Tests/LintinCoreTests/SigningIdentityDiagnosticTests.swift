import Foundation
import XCTest
@testable import LintinCore

final class SigningIdentityDiagnosticTests: XCTestCase {
    private func words(_ values: [UInt32], bigEndian: Bool = false) -> Data {
        Data(values.flatMap { value in
            (0..<4).map { UInt8(truncatingIfNeeded: value >> ((bigEndian ? 3 - $0 : $0) * 8)) }
        })
    }
    private func executable(_ signature: Data? = nil) -> Data {
        var data = words([0xfeedfacf, 0x0100000c, 0, 2, signature == nil ? 0 : 1, signature == nil ? 0 : 16, 0, 0])
        if let signature {
            data += words([0x1d, 16, 48, UInt32(signature.count)])
            data += signature
        }
        return data
    }
    private func signature(_ value: [String: Any]) throws -> Data {
        let plist = try PropertyListSerialization.data(fromPropertyList: value, format: .xml, options: 0)
        return words([0xfade0cc0, UInt32(28 + plist.count), 1, 5, 20, 0xfade7171, UInt32(8 + plist.count)], bigEndian: true) + plist
    }

    func testIdentityMismatchIsReadFromSignatureAndOtherEntitlementsStayPrivate() throws {
        let binary = executable(try signature(["application-identifier": "TESTTEAM00.app.other",
            "keychain-access-groups": ["private-keychain-marker"], "private-extra": "private-secret-marker"]))
        let report = SigningIdentityDiagnostic.inspect(binary, bundleIdentifier: "app.lintin.mobile")
        XCTAssertEqual(report.status, .available)
        XCTAssertEqual(report.applicationIdentifier, "TESTTEAM00.app.other")
        XCTAssertEqual(report.matchesBundle, false)
        XCTAssertFalse(report.cryptographicSignatureVerified)
        let encoded = String(decoding: try JSONEncoder().encode(report), as: UTF8.self)
        XCTAssertFalse(encoded.contains("private-"))
        XCTAssertFalse(encoded.contains("keychain"))
        XCTAssertEqual(SigningIdentityDiagnostic.inspect(binary, bundleIdentifier: "app.other").matchesBundle, true)
    }

    func testUnsignedMissingXMLAndMalformedAreNotReportedAsMatched() throws {
        XCTAssertEqual(SigningIdentityDiagnostic.inspect(executable(), bundleIdentifier: "app.test").status, .unsigned)
        let noXML = executable(words([0xfade0cc0, 12, 0], bigEndian: true))
        XCTAssertEqual(SigningIdentityDiagnostic.inspect(noXML, bundleIdentifier: "app.test").status, .noXMLEntitlements)
        let missing = executable(try signature(["unrelated": true]))
        XCTAssertEqual(SigningIdentityDiagnostic.inspect(missing, bundleIdentifier: "app.test").status, .missingApplicationIdentifier)
        let valid = executable(try signature(["application-identifier": "TESTTEAM00.app.test"]))
        for length in 0..<valid.count {
            let report = SigningIdentityDiagnostic.inspect(Data(valid.prefix(length)), bundleIdentifier: "app.test")
            XCTAssertNil(report.matchesBundle, "Truncated binary at \(length) cannot establish an identity")
        }
        for offset in [20, 36, 40, 44, 52, 56, 64, 72] {
            var malformed = valid
            malformed.replaceSubrange(offset..<(offset + 4), with: words([UInt32.max]))
            XCTAssertNil(SigningIdentityDiagnostic.inspect(malformed, bundleIdentifier: "app.test").matchesBundle)
        }
        let injected = executable(try signature(["application-identifier": "private-data\nhttps://example.invalid"]))
        let report = SigningIdentityDiagnostic.inspect(injected, bundleIdentifier: "app.test")
        XCTAssertEqual(report.status, .malformedSignature)
        XCTAssertNil(report.applicationIdentifier)
    }

    func testXMLPaddingAndUnrelatedSlotsDoNotHideTheIdentity() throws {
        let plist = try PropertyListSerialization.data(fromPropertyList: ["application-identifier": "TESTTEAM00.app.lintin.mobile"], format: .xml, options: 0)
        let payload = plist + Data(repeating: 0, count: 16)
        // An unhandled slot is deliberately unreadable. This reader inspects
        // only XML identity; it must not pretend to verify the other signature data.
        let blob = words([0xfade0cc0, UInt32(36 + payload.count), 2,
            0x20000, UInt32.max, 5, 28, 0xfade7171, UInt32(8 + payload.count)], bigEndian: true) + payload
        let report = SigningIdentityDiagnostic.inspect(executable(blob), bundleIdentifier: "app.lintin.mobile")
        XCTAssertEqual(report.status, .available)
        XCTAssertEqual(report.applicationIdentifier, "TESTTEAM00.app.lintin.mobile")
        XCTAssertEqual(report.matchesBundle, true)
        XCTAssertFalse(report.cryptographicSignatureVerified)
        XCTAssertNil(report.failureAt)
    }

    func testFailureStageAndWildcardIdentityAreExplicit() throws {
        var binary = executable(try signature(["application-identifier": "TESTTEAM00.app.test"]))
        binary.replaceSubrange(40..<44, with: words([UInt32.max]))
        let broken = SigningIdentityDiagnostic.inspect(binary, bundleIdentifier: "app.test")
        XCTAssertEqual(broken.failureAt, .signatureRange)
        XCTAssertEqual(broken.executableBytes, binary.count)
        XCTAssertNotNil(broken.signatureBytes)
        XCTAssertNil(broken.applicationIdentifier)
        let wildcard = SigningIdentityDiagnostic.inspect(executable(try signature(["application-identifier": "TESTTEAM00.*"])), bundleIdentifier: "app.test")
        XCTAssertEqual(wildcard.status, .invalidApplicationIdentifier)
        XCTAssertEqual(wildcard.failureAt, .identifierFormat)
        XCTAssertEqual(wildcard.applicationIdentifier, "TESTTEAM00.*")
        XCTAssertEqual(wildcard.matchesBundle, false)
    }

    #if os(macOS)
    func testRealAdHocSignedMachOWithApplicationIdentifier() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let source = directory.appendingPathComponent("main.c"), binary = directory.appendingPathComponent("fixture")
        let entitlements = directory.appendingPathComponent("entitlements.plist")
        try Data("int main(void) { return 0; }".utf8).write(to: source)
        try PropertyListSerialization.data(fromPropertyList: ["application-identifier": "TESTTEAM00.app.lintin.mobile"],
            format: .xml, options: 0).write(to: entitlements)
        for (command, args) in [("/usr/bin/xcrun", ["clang", "-arch", "arm64", source.path, "-o", binary.path]),
                                ("/usr/bin/codesign", ["--force", "--sign", "-", "--entitlements", entitlements.path, binary.path])] {
            let process = Process(); process.executableURL = URL(fileURLWithPath: command); process.arguments = args
            process.environment = ["PATH": "/usr/bin:/bin", "HOME": NSHomeDirectory(), "TMPDIR": NSTemporaryDirectory()]
            process.standardOutput = Pipe(); process.standardError = Pipe()
            try process.run(); process.waitUntilExit()
            XCTAssertEqual(process.terminationStatus, 0)
        }
        let report = SigningIdentityDiagnostic.inspect(try Data(contentsOf: binary), bundleIdentifier: "app.lintin.mobile")
        XCTAssertEqual(report.status, .available)
        XCTAssertEqual(report.applicationIdentifier, "TESTTEAM00.app.lintin.mobile")
        XCTAssertEqual(report.matchesBundle, true)
    }
    #endif
}
