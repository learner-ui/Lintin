import UIKit
import WebKit

/// Physical device insets belong to the full-size window, not the WebView
/// that Capacitor shortens for the keyboard (whose bottom safe inset becomes 0).
@MainActor
final class NativeViewportInsets: NSObject, WKScriptMessageHandler {
    private weak var webView: WKWebView?
    private var lastInsets: UIEdgeInsets?

    init(webView: WKWebView) {
        self.webView = webView
        super.init()
        let content = webView.configuration.userContentController
        content.add(self, name: "lintinViewportReady")
        content.addUserScript(WKUserScript(source: """
            document.addEventListener('DOMContentLoaded', () => {
                window.webkit.messageHandlers.lintinViewportReady.postMessage(null);
            }, { once: true });
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        publish(force: true) // Navigation/content-process reload creates a fresh document.
    }

    func publish(force: Bool = false) {
        guard let webView, let window = webView.window else { return }
        // CAPBridgeViewController.view IS its WebView, so reading view.safeAreaInsets
        // would repeat the shrinking-inset bug. The window retains physical insets.
        let insets = window.safeAreaInsets
        guard force || insets != lastInsets else { return }
        lastInsets = insets
        // Only UIKit geometry enters JavaScript. No content, credentials or DB state.
        let values = [("top", insets.top), ("right", insets.right),
                      ("bottom", insets.bottom), ("left", insets.left)]
        let setters = values.map { name, value in
            "s.setProperty('--native-safe-\(name)', '\(Double(value))px');"
        }.joined()
        webView.evaluateJavaScript("{ const s = document.documentElement?.style; if (s) { \(setters) } }") { _, error in
            if error != nil { NSLog("Native viewport inset update unavailable; CSS safe-area fallback remains active.") }
        }
    }
}
