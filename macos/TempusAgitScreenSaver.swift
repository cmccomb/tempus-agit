import AppKit
import OSLog
import QuartzCore
import ScreenSaver
import WebKit

@objc(TempusAgitScreenSaverView)
public final class TempusAgitScreenSaverView: ScreenSaverView, WKNavigationDelegate, WKScriptMessageHandler {
    private let logger = Logger(subsystem: "com.mccomb.tempusagit.saver", category: "playback")
    private var webView: WKWebView?
    private var nextProbe = TimeInterval.zero
    private var frameBuffer: LatestFrameBuffer<DisplayFrameTick>?
    private var lastDisplayTick = -TimeInterval.infinity
    private var stopDisplayLink: (() -> Void)?
    private var setDisplayLinkRate: ((Bool) -> Void)?

    public override init?(frame: NSRect, isPreview: Bool) {
        super.init(frame: frame, isPreview: isPreview)
        configure()
    }

    public required init?(coder: NSCoder) {
        super.init(coder: coder)
        configure()
    }

    private func configure() {
        animationTimeInterval = 1.0 / 60.0
        wantsLayer = true
        layer?.backgroundColor = NSColor.black.cgColor
    }

    public override func startAnimation() {
        super.startAnimation()
        guard webView == nil else { return }
        guard let bundle = Bundle(identifier: "com.mccomb.tempusagit.saver"),
              let webRoot = bundle.resourceURL?.appendingPathComponent("web", isDirectory: true),
              webRoot.isFileURL else {
            logger.error("screen saver resources unavailable")
            return
        }
        var page = URLComponents(url: webRoot.appendingPathComponent("index.html").absoluteURL, resolvingAgainstBaseURL: true)
        page?.queryItems = [URLQueryItem(name: "ui", value: "0")]
        guard let pageURL = page?.url, pageURL.isFileURL else { return }

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        // ScreenSaverEngine hosts legacy savers through a view bridge. On
        // recent macOS releases WebKit can misclassify that bridged window as
        // occluded and suspend its web process after the first few frames.
        // A screen saver is intentionally active while its host is otherwise
        // idle, so keep its rendering scheduler live.
        if #available(macOS 14.0, *) {
            configuration.preferences.inactiveSchedulingPolicy = .none
        }
        configuration.userContentController.add(self, name: "playback")
        configuration.userContentController.addUserScript(WKUserScript(source: """
            window.__tempusNativeScreenSaver = true;
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        configuration.userContentController.addUserScript(WKUserScript(source: """
            const settings = document.querySelector('#settings-toggle');
            if (settings) settings.hidden = true;
            """, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        let view = WKWebView(frame: bounds, configuration: configuration)
        view.autoresizingMask = [.width, .height]
        view.navigationDelegate = self
        view.allowsMagnification = false
        view.setValue(false, forKey: "drawsBackground")
        view.underPageBackgroundColor = .clear
        addSubview(view)
        webView = view
        frameBuffer = LatestFrameBuffer { [weak self, weak view] tick, completion in
            guard let self, let view, self.webView === view else {
                completion()
                return
            }
            self.renderFrame(tick, in: view, completion: completion)
        }
        nextProbe = ProcessInfo.processInfo.systemUptime + 2
        logger.notice("started preview=\(self.isPreview, privacy: .public)")
        view.loadFileURL(pageURL, allowingReadAccessTo: webRoot)
        if #available(macOS 14.0, *), let screen = window?.screen ?? NSScreen.main,
           screen.maximumFramesPerSecond > 0 {
            let maximumRate = Float(screen.maximumFramesPerSecond)
            let steadyRate = min(60, maximumRate)
            var activeRate = steadyRate
            let link = screen.displayLink(target: self, selector: #selector(displayTick(_:)))
            link.preferredFrameRateRange = CAFrameRateRange(
                minimum: steadyRate, maximum: steadyRate, preferred: steadyRate)
            link.add(to: .main, forMode: .common)
            stopDisplayLink = { link.invalidate() }
            setDisplayLinkRate = { [weak link] digitTransition in
                let requestedRate = digitTransition ? maximumRate : steadyRate
                guard requestedRate != activeRate else { return }
                activeRate = requestedRate
                link?.preferredFrameRateRange = CAFrameRateRange(
                    minimum: requestedRate, maximum: requestedRate, preferred: requestedRate)
            }
        }
    }

    public override func animateOneFrame() {
        let now = ProcessInfo.processInfo.systemUptime
        // The host timer covers macOS 13 and displays with a paused display link.
        guard now - lastDisplayTick >= 0.10 else { return }
        advanceFrame(at: now)
    }

    @available(macOS 14.0, *)
    @objc private func displayTick(_ link: CADisplayLink) {
        lastDisplayTick = ProcessInfo.processInfo.systemUptime
        advanceFrame(at: link.targetTimestamp, source: "display")
    }

    private func advanceFrame(at now: TimeInterval, source: String = "timer") {
        frameBuffer?.submit(DisplayFrameTick(timestamp: now, source: source))
    }

    private func renderFrame(
        _ tick: DisplayFrameTick,
        in view: WKWebView,
        completion: @escaping () -> Void
    ) {
        let sample = tick.timestamp >= nextProbe
        if sample { nextProbe = tick.timestamp + 15 }
        // The legacy view bridge can throttle WebKit's display-link callbacks
        // even while ScreenSaverEngine is calling us at its normal cadence. A
        // one-entry latest-tick buffer fills the avoidable gap after a slow
        // frame without ever building a stale queue.
        let timestamp = tick.timestamp * 1_000
        let script = sample ? """
            (() => {
              const frames = window.__tempusAdvanceScreenSaver?.(\(timestamp));
              const data = document.body?.dataset;
              const canvas = document.querySelector('#simulation');
              return { clock: data?.physicalClock, mode: data?.selectedMode, frame: data?.frameNow,
                       width: canvas?.width, height: canvas?.height, ready: data?.playbackReady, frames,
                       digitTransition: data?.digitTransition === 'snake' };
            })();
            """ : "(() => { window.__tempusAdvanceScreenSaver?.(\(timestamp)); return document.body?.dataset?.digitTransition === 'snake'; })()"
        view.evaluateJavaScript(script) { [weak self, weak view] result, error in
            defer { completion() }
            guard let self, let view, self.webView === view else { return }
            let digitTransition = (result as? Bool)
                ?? ((result as? [String: Any])?["digitTransition"] as? Bool)
                ?? false
            self.setDisplayLinkRate?(digitTransition)
            guard sample else { return }
            if let frame = result as? [String: Any], frame["ready"] as? String == "true" {
                let clock = frame["clock"] as? String ?? "?"
                let mode = frame["mode"] as? String ?? "?"
                let stamp = frame["frame"] as? String ?? "?"
                let width = frame["width"] as? Int ?? 0
                let height = frame["height"] as? Int ?? 0
                let frames = frame["frames"] as? Int ?? 0
                self.logger.notice("frame clock=\(clock, privacy: .public) mode=\(mode, privacy: .public) stamp=\(stamp, privacy: .public) canvas=\(width, privacy: .public)x\(height, privacy: .public) frames=\(frames, privacy: .public) source=\(tick.source, privacy: .public)")
            } else if let error {
                self.logger.error("frame probe failed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    public override func stopAnimation() {
        stopDisplayLink?()
        stopDisplayLink = nil
        setDisplayLinkRate = nil
        frameBuffer?.cancel()
        frameBuffer = nil
        lastDisplayTick = -.infinity
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "playback")
        webView?.navigationDelegate = nil
        webView?.stopLoading()
        webView?.removeFromSuperview()
        webView = nil
        super.stopAnimation()
    }

    public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        logger.error("navigation failed: \(error.localizedDescription, privacy: .public)")
    }

    public func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let report = message.body as? [String: Any] else { return }
        let clock = report["clock"] as? String ?? "?"
        let mode = report["mode"] as? String ?? "?"
        logger.notice("ready clock=\(clock, privacy: .public) mode=\(mode, privacy: .public)")
    }
}
