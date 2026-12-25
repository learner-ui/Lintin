import Foundation

public struct PlaybackPreferences: Codable, Sendable {
    public let rate: Float
    public let volume: Float
    var isValid: Bool { rate.isFinite && (0.5...3.5).contains(rate) && volume.isFinite && (0...1).contains(volume) }
    static let initial = PlaybackPreferences(rate: 1, volume: 1)
}

/// Device preferences only, never media/catalog facts. Inject a private suite in tests.
@MainActor public final class PlaybackPreferencesStore {
    private let defaults: UserDefaults
    private let key = "lintin.playback.preferences.v1"
    public init(defaults: UserDefaults) { self.defaults = defaults }

    public func load() -> PlaybackPreferences {
        guard let data = defaults.data(forKey: key),
              let value = try? JSONDecoder().decode(PlaybackPreferences.self, from: data), value.isValid else {
            return .initial
        }
        return value
    }

    public func save(rate: Float, volume: Float) throws {
        let value = PlaybackPreferences(rate: rate, volume: volume)
        guard value.isValid else { throw LibraryDatabaseError.invalidInput }
        defaults.set(try JSONEncoder().encode(value), forKey: key)
    }
}
