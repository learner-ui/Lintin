import AVFoundation
import Capacitor
import LintinCore
import UIKit

/// Display adapter only. Removing the WebView or hiding video never pauses or
/// replaces the process-owned player. No resolved stream URL crosses the bridge.
@objc(VideoSurfacePlugin)
public final class VideoSurfacePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VideoSurfacePlugin"
    public let jsName = "LintinVideoSurface"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "attach", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "layout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "detach", returnType: CAPPluginReturnPromise)
    ]
    private var token: String?
    private var episodeID: Int?
    private var videoID: String?
    private var observation: (NativePlaybackRuntime, UUID)?
    private var surface: UIView?
    private var layer: AVPlayerLayer?
    private var visible = false
    private var lifecycle: [NSObjectProtocol] = []

    public override func load() {
        for name in [UIApplication.didEnterBackgroundNotification, UIApplication.willEnterForegroundNotification] {
            lifecycle.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                let background = note.name == UIApplication.didEnterBackgroundNotification
                Task { @MainActor in
                    guard let self else { return }
                    self.layer?.player = background ? nil : self.observation?.0.engine.videoPlayer
                }
            })
        }
    }

    @objc func attach(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                let runtime = try MobilePlaybackRuntime.shared.get()
                guard let id = call.getInt("episodeID"), let video = call.getString("videoID"),
                      runtime.engine.snapshot.episodeID == id, runtime.engine.snapshot.youtubeVideoID == video,
                      let webView = self.bridge?.webView, let parent = webView.superview else {
                    call.reject("视频已切换。", "STALE_VIDEO"); return
                }
                self.removeSurface()
                let token = UUID().uuidString
                self.token = token; self.episodeID = id; self.videoID = video
                let surface = UIView(); surface.clipsToBounds = true
                surface.isUserInteractionEnabled = false; surface.isHidden = true
                let layer = AVPlayerLayer(player: runtime.engine.videoPlayer)
                layer.videoGravity = .resizeAspect
                surface.layer.addSublayer(layer); parent.addSubview(surface)
                self.surface = surface; self.layer = layer
                let observer = runtime.observe(playback: { [weak self, weak runtime] state in
                    guard let self, let runtime else { return }
                    let matchesVideo = state.episodeID == self.episodeID
                        && state.youtubeVideoID == self.videoID
                        && state.clipReview == nil
                    let desiredPlayer: AVPlayer? = (UIApplication.shared.applicationState == .background || !matchesVideo)
                        ? nil : runtime.engine.videoPlayer
                    if self.layer?.player !== desiredPlayer {
                        self.layer?.player = desiredPlayer
                    }
                    let shouldHide = !self.visible || !matchesVideo
                        || state.status == "failed" || state.status == "loading"
                    if self.surface?.isHidden != shouldHide {
                        self.surface?.isHidden = shouldHide
                    }
                }, queue: { _ in })
                self.observation = (runtime, observer)
                call.resolve(["token": token])
            } catch { call.reject("视频画面无法连接。", "VIDEO_SURFACE_UNAVAILABLE") }
        }
    }

    @objc func layout(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard call.getString("token") == self.token, let surface = self.surface,
                  let layer = self.layer, let webView = self.bridge?.webView else { call.resolve(); return }
            let names = ["x", "y", "width", "height", "clipX", "clipY", "clipWidth", "clipHeight", "viewportWidth"]
            let values = names.compactMap { call.getDouble($0) }
            guard values.count == names.count, values.allSatisfy({ $0.isFinite && abs($0) < 100_000 }),
                  values[2] >= 0, values[3] >= 0, values[6] >= 0, values[7] >= 0, values[8] > 0 else {
                call.reject("无效视频区域。", "INVALID_VIDEO_GEOMETRY"); return
            }
            let scale = webView.bounds.width / values[8]
            CATransaction.begin(); CATransaction.setDisableActions(true)
            surface.frame = webView.convert(CGRect(x: values[4] * scale, y: values[5] * scale,
                                                   width: values[6] * scale, height: values[7] * scale), to: surface.superview)
            layer.frame = CGRect(x: (values[0] - values[4]) * scale, y: (values[1] - values[5]) * scale,
                                 width: values[2] * scale, height: values[3] * scale)
            layer.cornerRadius = min(100, max(0, call.getDouble("radius") ?? 0)) * scale
            layer.masksToBounds = true
            self.visible = call.getBool("visible") == true
            let state = self.observation?.0.engine.snapshot
            surface.isHidden = !self.visible || state?.episodeID != self.episodeID || state?.youtubeVideoID != self.videoID
                || state?.clipReview != nil || state?.status == "failed" || state?.status == "loading"
            CATransaction.commit()
            call.resolve()
        }
    }

    @objc func detach(_ call: CAPPluginCall) {
        Task { @MainActor in
            if call.getString("token") == self.token { self.removeSurface() }
            call.resolve()
        }
    }

    @MainActor private func removeSurface() {
        if let (runtime, id) = observation { runtime.removeObserver(id) }
        observation = nil; layer?.player = nil; surface?.removeFromSuperview()
        surface = nil; layer = nil; token = nil; episodeID = nil; videoID = nil; visible = false
    }
    deinit {
        for observer in lifecycle { NotificationCenter.default.removeObserver(observer) }
        let observed = observation, view = surface
        Task { @MainActor in
            if let (runtime, id) = observed { runtime.removeObserver(id) }
            view?.removeFromSuperview()
        }
    }
}
