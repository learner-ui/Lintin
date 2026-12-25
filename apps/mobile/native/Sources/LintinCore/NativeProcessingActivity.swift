#if os(iOS)
import UIKit

/// A confirmed foreground AI task temporarily keeps the screen awake.
/// An older request finishing cannot release a newer request's lease.
@MainActor public final class NativeProcessingActivity {
    public static let shared = NativeProcessingActivity()
    private var tokens: Set<String> = []
    private var previousIdleSetting: Bool?
    private let readIdle: () -> Bool
    private let writeIdle: (Bool) -> Void

    init(read: (() -> Bool)? = nil, write: ((Bool) -> Void)? = nil) {
        readIdle = read ?? { UIApplication.shared.isIdleTimerDisabled }
        writeIdle = write ?? { UIApplication.shared.isIdleTimerDisabled = $0 }
    }

    public func set(_ token: String, active: Bool) {
        if active {
            if tokens.isEmpty { previousIdleSetting = readIdle() }
            tokens.insert(token)
            writeIdle(true)
        } else {
            tokens.remove(token)
            if tokens.isEmpty, let previousIdleSetting {
                writeIdle(previousIdleSetting)
                self.previousIdleSetting = nil
            }
        }
    }
}
#endif
