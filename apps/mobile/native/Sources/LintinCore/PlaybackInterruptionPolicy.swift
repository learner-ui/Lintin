public enum PlaybackControlError: Error { case interrupted, sessionUnavailable }

/// System permission to resume is necessary but never overrides a later user pause or route disconnect.
struct PlaybackInterruptionPolicy {
    private(set) var interrupted = false
    private var resumeAfterInterruption = false

    mutating func begin(wantedPlayback: Bool) {
        if !interrupted { resumeAfterInterruption = wantedPlayback }
        interrupted = true
    }
    mutating func cancelResume() { resumeAfterInterruption = false }
    mutating func end(shouldResume: Bool) -> Bool {
        let resume = interrupted && resumeAfterInterruption && shouldResume
        interrupted = false; resumeAfterInterruption = false
        return resume
    }
}
