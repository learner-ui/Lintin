import Capacitor
import LintinCore
import OSLog
import UIKit
import WebKit

/// Intercepts termination only; all other navigation methods retain Capacitor ownership.
final class WebContentRecoveryDelegate: NSObject, WKNavigationDelegate {
    private let downstream: WKNavigationDelegate
    private weak var owner: UIViewController?
    private var policy = WebContentRecoveryPolicy()
    private var recoveryAlert: UIAlertController?
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "web-recovery")

    init(downstream: WKNavigationDelegate, owner: UIViewController) {
        self.downstream = downstream
        self.owner = owner
        super.init()
    }

    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || downstream.responds(to: selector)
    }

    override func forwardingTarget(for selector: Selector!) -> Any? {
        downstream.responds(to: selector) ? downstream : super.forwardingTarget(for: selector)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let playbackStatus = (try? MobilePlaybackRuntime.shared.get())?.engine.snapshot.status
        let shouldAutoRecover = policy.contentTerminated()
        PlaybackDiagnosticJournal.shared.record(.webTerminated, playbackStatus: playbackStatus, retry: policy.terminations)
        if shouldAutoRecover {
            PlaybackDiagnosticJournal.shared.record(.webAutoRecovery, playbackStatus: playbackStatus, retry: policy.automaticRecoveries)
            Self.logger.info("Web content automatic recovery attempt=\(self.policy.automaticRecoveries)")
            downstream.webViewWebContentProcessDidTerminate?(webView)
            return
        }
        PlaybackDiagnosticJournal.shared.record(.webRecoveryExhausted, playbackStatus: playbackStatus, retry: policy.automaticRecoveries)
        Self.logger.error("Web content automatic recovery budget exhausted terminations=\(self.policy.terminations)")
        guard recoveryAlert == nil, let owner else { return }
        let alert = UIAlertController(title: "界面暂时无法恢复",
            message: "已停止自动重试。你的账号资料不会丢失，播放状态仍由系统保留。",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "重试", style: .default) { [weak self, weak webView] _ in
            guard let self, let webView else { return }
            self.recoveryAlert = nil
            self.policy.manualRetry()
            let currentStatus = (try? MobilePlaybackRuntime.shared.get())?.engine.snapshot.status
            PlaybackDiagnosticJournal.shared.record(.webManualRecovery, playbackStatus: currentStatus, retry: self.policy.manualRetries)
            Self.logger.info("Web content manual recovery attempt=\(self.policy.manualRetries)")
            self.downstream.webViewWebContentProcessDidTerminate?(webView)
        })
        recoveryAlert = alert
        owner.present(alert, animated: true)
    }
}
