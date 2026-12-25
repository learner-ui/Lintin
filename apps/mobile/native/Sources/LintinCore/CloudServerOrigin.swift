import Foundation

/// A self-hosted client never guesses a server or accepts a login URL as an origin.
public enum CloudServerOrigin {
    public static let preference = "LintinServerOrigin"

    public static func resolve(selfHosted: Bool, address: String?) -> URL? {
        guard selfHosted else { return CloudAccountSession.productionOrigin }
        guard var raw = address?.trimmingCharacters(in: .whitespacesAndNewlines),
              raw.utf8.count <= 270, raw.utf8.allSatisfy({ $0 < 128 }) else { return nil }
        raw = raw.lowercased()
        if raw.hasSuffix("/") { raw.removeLast() }
        if raw.hasSuffix(":443") { raw.removeLast(4) }
        guard raw.hasPrefix("https://") else { return nil }
        let host = String(raw.dropFirst(8))
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard host.count <= 253, labels.count >= 2,
              host != "lintin.top", !host.hasSuffix(".lintin.top"),
              labels.last?.first?.isLetter == true,
              labels.allSatisfy({ label in
                  (1...63).contains(label.count) && label.first != "-" && label.last != "-"
                  && label.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" }
              }),
              let url = URL(string: raw), url.host == host else { return nil }
        return url
    }
}
