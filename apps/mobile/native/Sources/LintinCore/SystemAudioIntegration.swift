#if os(iOS)
import AVFoundation
import MediaPlayer
import UIKit
import OSLog

@MainActor final class SystemAudioIntegration {
    private weak var player: NativeAudioPlayer?
    private var observers: [NSObjectProtocol] = []
    private var targets: [(MPRemoteCommand, Any)] = []
    private var lastState: NativePlaybackSnapshot?
    private var publicationPolicy = NowPlayingPublicationPolicy()
    private let clock: () -> TimeInterval
    private(set) var nowPlayingPublishCountForTesting = 0
    private(set) var commandUpdateCountForTesting = 0
    // One application-owned player uses the default centers, as in Apple's
    // sample. Publishing here does not prove that a system-surface tap reopens
    // the installed app; that requires a separate signed-device activation test.
    // https://developer.apple.com/documentation/mediaplayer/mpnowplayinginfocenter/default()
    // https://developer.apple.com/documentation/mediaplayer/becoming-a-now-playable-app
    private let infoCenter = MPNowPlayingInfoCenter.default()
    private let commandCenter = MPRemoteCommandCenter.shared()
    private var podcastTitle: String?
    private var artworkURL: URL?
    private var artwork: MPMediaItemArtwork?
    private var artworkTask: Task<Void, Never>?
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "system-audio")

    init(player: NativeAudioPlayer, clock: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        self.player = player
        self.clock = clock
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] notification in
            let type = (notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber)?.uintValue
            let options = (notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? NSNumber)?.uintValue ?? 0
            let wasSuspended = (notification.userInfo?[AVAudioSessionInterruptionReasonKey] as? NSNumber)?.uintValue
                == AVAudioSession.InterruptionReason.appWasSuspended.rawValue
            Task { @MainActor in
                guard let self, let player = self.player else { return }
                if type == AVAudioSession.InterruptionType.began.rawValue {
                    // iOS posts appWasSuspended when suspending an already-paused app; ignore to avoid spurious wakeups/checkpoints.
                    if wasSuspended && !player.isActivelyPlayingOrPreparing { return }
                    player.interruptionBegan()
                } else if type == AVAudioSession.InterruptionType.ended.rawValue {
                    await player.interruptionEnded(shouldResume: AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume))
                }
            }
        })
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] notification in
            let reason = (notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? NSNumber)?.uintValue
            if reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
                Task { @MainActor in
                    guard let player = self?.player, player.isActivelyPlayingOrPreparing else { return }
                    player.pause()
                }
            }
        })
        observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.player?.mediaServicesReset() }
        })
        observers.append(center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.player?.checkpoint() }
        })
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                self?.player?.checkpoint()
                self?.player?.setBackgrounded(true)
            }
        })
        observers.append(center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                self?.player?.setBackgrounded(false)
            }
        })
        observers.append(center.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.player?.checkpoint() }
        })
        let commands = commandCenter
        add(commands.playCommand) { player, _ in try await player.resume() }
        add(commands.pauseCommand) { player, _ in player.pause() }
        add(commands.togglePlayPauseCommand) { player, _ in
            if ["playing", "buffering", "loading"].contains(player.snapshot.status) { player.pause() }
            else { try await player.resume() }
        }
        commands.skipForwardCommand.preferredIntervals = [15]
        commands.skipBackwardCommand.preferredIntervals = [15]
        add(commands.skipForwardCommand) { player, _ in try await player.seek(to: player.snapshot.position + 15) }
        add(commands.skipBackwardCommand) { player, _ in try await player.seek(to: max(0, player.snapshot.position - 15)) }
        add(commands.changePlaybackPositionCommand) { player, value in
            guard let value else { throw LibraryDatabaseError.invalidInput }
            try await player.seek(to: value)
        }
        commands.changePlaybackRateCommand.supportedPlaybackRates = [0.5, 1, 1.25, 1.5, 2, 3]
        add(commands.changePlaybackRateCommand) { player, value in
            guard let value else { throw LibraryDatabaseError.invalidInput }
            try player.setRate(Float(value))
        }
        add(commands.nextTrackCommand) { player, _ in player.onSkip?(true) }
        add(commands.previousTrackCommand) { player, _ in player.onSkip?(false) }
        update(player.snapshot, podcastTitle: nil, artworkURL: nil)
    }

    func invalidatePublication() {
        lastState = nil
        publicationPolicy.invalidate()
    }

    func markPositionDiscontinuity() {
        publicationPolicy.markPositionDiscontinuity()
    }

    private func add(_ command: MPRemoteCommand, action: @escaping @MainActor (NativeAudioPlayer, Double?) async throws -> Void) {
        let target = command.addTarget { [weak self] event in
            PlaybackDiagnosticJournal.shared.record(.remoteCommand)
            let value = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime
                ?? (event as? MPChangePlaybackRateCommandEvent).map { Double($0.playbackRate) }
            Task { @MainActor in
                guard let player = self?.player else { return }
                do { try await action(player, value) }
                catch {
                    PlaybackDiagnosticJournal.shared.record(.remoteCommandFailed)
                    Self.logger.error("Remote audio command failed"); player.reportSystemFailure()
                }
            }
            // Accepted for asynchronous handling. UI/Now Playing reflects the actual AVPlayer outcome.
            return .success
        }
        targets.append((command, target))
    }

    func update(_ state: NativePlaybackSnapshot, podcastTitle: String?, artworkURL: URL?) {
        if self.artworkURL != artworkURL {
            artworkTask?.cancel(); artwork = nil; self.artworkURL = artworkURL
            if let artworkURL {
                artworkTask = Task { [weak self] in
                    do {
                        let image = try await NowPlayingArtwork.load(artworkURL)
                        guard !Task.isCancelled, let self, self.artworkURL == artworkURL else { return }
                        self.artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
                        let fresh = self.player?.currentMediaSnapshotForNowPlaying() ?? self.lastState
                        if let fresh, fresh.episodeID != nil {
                            self.update(fresh, podcastTitle: self.podcastTitle, artworkURL: self.artworkURL)
                        }
                    } catch {
                        if !Task.isCancelled { Self.logger.warning("Now Playing artwork unavailable") }
                    }
                }
            }
        }
        self.podcastTitle = podcastTitle

        let evaluation = publicationPolicy.evaluate(
            state: state,
            podcastTitle: podcastTitle,
            hasArtwork: artwork != nil,
            now: clock()
        )

        if evaluation.updateCommands {
            let cmd = evaluation.commands
            for (command, _) in targets { command.isEnabled = cmd.available }
            // A selected item with a recoverable playback failure still needs Play.
            // Disabling every command made the system player unable to retry it.
            commandCenter.playCommand.isEnabled = cmd.hasEpisode
            commandCenter.togglePlayPauseCommand.isEnabled = cmd.hasEpisode
            commandCenter.nextTrackCommand.isEnabled = cmd.hasNext
            commandCenter.previousTrackCommand.isEnabled = cmd.hasPrevious
            commandUpdateCountForTesting += 1
        }

        switch evaluation.info {
        case .clear:
            artworkTask?.cancel(); artworkTask = nil; self.artworkURL = nil; artwork = nil
            infoCenter.nowPlayingInfo = nil
            if lastState != nil { PlaybackDiagnosticJournal.shared.record(.mediaCleared) }
            lastState = nil
        case .publish:
            publish(state)
            lastState = state
        case .skip:
            break
        }
    }

    private func publish(_ state: NativePlaybackSnapshot) {
        var info: [String: Any] = [MPMediaItemPropertyTitle: state.title ?? "",
            MPMediaItemPropertyAlbumTitle: podcastTitle ?? "", MPNowPlayingInfoPropertyElapsedPlaybackTime: state.position,
            MPNowPlayingInfoPropertyPlaybackRate: state.status == "playing" ? state.rate : 0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: state.rate,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue]
        if let duration = state.duration { info[MPMediaItemPropertyPlaybackDuration] = duration }
        if let artwork { info[MPMediaItemPropertyArtwork] = artwork }
        if let id = state.episodeID { info[MPNowPlayingInfoPropertyExternalContentIdentifier] = "lintin:episode:\(id)" }
        infoCenter.nowPlayingInfo = info
        nowPlayingPublishCountForTesting += 1
        if lastState?.episodeID != state.episodeID || lastState?.status != state.status {
            PlaybackDiagnosticJournal.shared.record(.mediaPublished, playbackStatus: state.status)
        }
    }

    deinit {
        artworkTask?.cancel()
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        for (command, target) in targets { command.removeTarget(target) }
    }
}
#endif
