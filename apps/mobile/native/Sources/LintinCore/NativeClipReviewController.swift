import Foundation

/// Clip Review on the single native engine (plan §8.2, P7-05). Natural end advances here, not in
/// JS, so review continues while React is suspended. Global episode controls end the review first.
@MainActor public final class NativeClipReviewController {
    private let engine: NativeAudioPlayer
    private let clipSource: (String) async throws -> PlaybackSource
    private var version = 0
    private var pendingClipID: String?
    var onStart: (() -> Void)?

    init(engine: NativeAudioPlayer, clipSource: @escaping (String) async throws -> PlaybackSource) {
        self.engine = engine; self.clipSource = clipSource
        engine.onClipEnded = { [weak self] id in
            let token = self?.version
            Task { @MainActor in
                guard let self, token == self.version else { return }
                await self.clipEnded(id)
            }
        }
    }

    public var isActive: Bool { engine.snapshot.clipReview != nil }

    public func start(clipIDs: [String], index: Int) async throws {
        guard !clipIDs.isEmpty, clipIDs.count <= 500, Set(clipIDs).count == clipIDs.count,
              clipIDs.allSatisfy(ManagedClipFiles.valid), clipIDs.indices.contains(index) else { throw LibraryDatabaseError.invalidInput }
        try await load(ClipReviewQueue(clipIDs: clipIDs, index: index, autoplayNext: true))
    }

    public func move(to index: Int) async throws {
        guard var review = engine.reviewQueue, review.clipIDs.indices.contains(index) else { throw LibraryDatabaseError.invalidInput }
        review.index = index
        try await load(review)
    }

    public func setAutoplay(_ value: Bool) { engine.setReviewAutoplay(value) }

    public func play() async throws {
        guard isActive else { throw LibraryDatabaseError.invalidInput }
        try await engine.resume()
    }

    public func pause() { cancelPendingTransition(); engine.pause() }

    public func seek(to seconds: Double) async throws {
        guard isActive else { throw LibraryDatabaseError.invalidInput }
        try await engine.seek(to: seconds)
    }

    func cancelPendingTransition() { version += 1; pendingClipID = nil }

    public func end() { cancelPendingTransition(); engine.endClipReview() }

    /// Called before a Clip file is deleted: stop playing it and restore the episode selection.
    public func release(clipID: String) {
        guard engine.snapshot.clipReview?.clipID == clipID || pendingClipID == clipID else { return }
        end()
    }

    /// Lock-screen / headset next and previous move within the review while one is active.
    public func skip(forward: Bool) async throws {
        guard let review = engine.reviewQueue else { return }
        let target = review.index + (forward ? 1 : -1)
        guard review.clipIDs.indices.contains(target) else { return }
        try await move(to: target)
    }

    private func load(_ review: ClipReviewQueue, userInitiated: Bool = true) async throws {
        onStart?()
        version += 1; let token = version
        pendingClipID = review.clipIDs[review.index]
        defer { if token == version { pendingClipID = nil } }
        let source = try await clipSource(review.clipIDs[review.index])
        guard token == version else { return }
        try await engine.loadClip(source, review: review, userInitiated: userInitiated)
    }

    private func clipEnded(_ id: String) async {
        guard var review = engine.reviewQueue, review.clipIDs[review.index] == id, review.autoplayNext,
              review.clipIDs.indices.contains(review.index + 1) else { return }
        review.index += 1
        do { try await load(review, userInitiated: false) } catch { engine.reportSystemFailure() }
    }
}
