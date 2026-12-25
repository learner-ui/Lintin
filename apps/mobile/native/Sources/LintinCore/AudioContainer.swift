import AudioToolbox
import Foundation

enum AudioContainer {
    static let suffixes = ["m4a", "mp4", "mp3", "wav", "aiff", "caf", "aac", "flac"]
    static func suffix(of url: URL) throws -> String {
        // AudioFile.h: a zero type hint allows recognition from container bytes, independent of the extension.
        var handle: AudioFileID?
        guard AudioFileOpenURL(url as CFURL, .readPermission, 0, &handle) == noErr, let handle else { throw DownloadError.invalidFile }
        defer { AudioFileClose(handle) }
        var format: AudioFileTypeID = 0
        var size = UInt32(MemoryLayout<AudioFileTypeID>.size)
        guard AudioFileGetProperty(handle, kAudioFilePropertyFileFormat, &size, &format) == noErr else { throw DownloadError.invalidFile }
        let mapping: [AudioFileTypeID: String] = [kAudioFileM4AType: "m4a", kAudioFileMPEG4Type: "mp4", kAudioFileMP3Type: "mp3",
            kAudioFileWAVEType: "wav", kAudioFileAIFFType: "aiff", kAudioFileCAFType: "caf", kAudioFileAAC_ADTSType: "aac", kAudioFileFLACType: "flac"]
        guard let suffix = mapping[format] else { throw DownloadError.invalidFile }
        return suffix
    }
}
