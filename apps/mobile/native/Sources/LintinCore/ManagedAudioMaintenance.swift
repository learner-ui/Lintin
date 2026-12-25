import Foundation

extension ManagedAudioFiles {
    /// Opaque system data may contain private request metadata; it never enters the bridge, DB or logs.
    func saveResumeData(_ data: Data, episodeID: Int, attempt: String) throws {
        guard !data.isEmpty, data.count <= 8 * 1024 * 1024 else { return }
        var url = try checkedLocation(episodeID: episodeID, attempt: attempt, suffix: "resume")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        #if os(iOS)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
        #endif
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try url.setResourceValues(values)
    }

    func resumeData(episodeID: Int, attempt: String) throws -> Data? {
        let url = try checkedLocation(episodeID: episodeID, attempt: attempt, suffix: "resume")
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard values.isRegularFile == true, let size = values.fileSize, size > 0, size <= 8 * 1024 * 1024 else { return nil }
        return try Data(contentsOf: url)
    }

    /// Only known generated filenames in real numeric directories are eligible. Unknown files are left alone.
    func cleanOrphans(records: [DownloadRecord]) throws -> Int {
        let rootValues = try root.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        guard rootValues.isDirectory == true, rootValues.isSymbolicLink != true else { throw DownloadError.invalidFile }
        let byID = Dictionary(uniqueKeysWithValues: records.map { ($0.episodeID, $0) })
        var removed = 0
        for directory in try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey]) {
            let values = try directory.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            guard values.isDirectory == true, values.isSymbolicLink != true, let id = Int(directory.lastPathComponent), id > 0,
                  String(id) == directory.lastPathComponent,
                  directory.resolvingSymlinksInPath().path == root.appendingPathComponent(String(id)).resolvingSymlinksInPath().path else { continue }
            let record = byID[id]
            for file in try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey]) {
                let attributes = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
                guard attributes.isRegularFile == true, attributes.isSymbolicLink != true else { continue }
                let parts = file.lastPathComponent.split(separator: ".", maxSplits: 1).map(String.init)
                guard parts.count == 2, let uuid = UUID(uuidString: parts[0]), uuid.uuidString == parts[0] else { continue }
                let suffix = parts[1]
                let probe = AudioContainer.suffixes.contains(suffix) || AudioContainer.suffixes.contains(String(suffix.dropFirst(6))) && suffix.hasPrefix("probe.")
                let known = ["audio", "partial", "resume"].contains(suffix) || AudioContainer.suffixes.map({ "playback." + $0 }).contains(suffix)
                guard known || probe else { continue }
                if probe && record?.state == "DOWNLOADING" { continue }
                if !probe, record?.attempt == parts[0] {
                    if record?.state == "DOWNLOADING" { continue }
                    if record?.state == "DOWNLOADED" && (suffix == "audio" || suffix.hasPrefix("playback.")) { continue }
                    if record?.state == "FAILED" && suffix == "resume" { continue }
                }
                try FileManager.default.removeItem(at: file)
                removed += 1
            }
        }
        return removed
    }
}
