import AppKit
import OSLog
import ScreenSaver
import WebKit

@objc(TempusAgitScreenSaverView)
public final class TempusAgitScreenSaverView: ScreenSaverView, WKNavigationDelegate, WKScriptMessageHandler {
    private let logger = Logger(subsystem: "com.mccomb.tempusagit.saver", category: "playback")
    private var webView: WKWebView?
    private var nextProbe = TimeInterval.zero
    private var probeInFlight = false

    public override init?(frame: NSRect, isPreview: Bool) {
        super.init(frame: frame, isPreview: isPreview)
        configure()
    }

    public required init?(coder: NSCoder) {
        super.init(coder: coder)
        configure()
    }

    private func configure() {
        animationTimeInterval = 1.0 / 30.0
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
        configuration.userContentController.add(self, name: "playback")
        configuration.userContentController.addUserScript(WKUserScript(source: """
            const settings = document.querySelector('#settings-toggle');
            if (settings) settings.hidden = true;
            """, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        let view = WKWebView(frame: bounds, configuration: configuration)
        view.autoresizingMask = [.width, .height]
        view.navigationDelegate = self
        view.allowsMagnification = false
        addSubview(view)
        webView = view
        nextProbe = ProcessInfo.processInfo.systemUptime + 2
        logger.notice("started preview=\(self.isPreview, privacy: .public)")
        view.loadFileURL(pageURL, allowingReadAccessTo: webRoot)
    }

    public override func animateOneFrame() {
        let now = ProcessInfo.processInfo.systemUptime
        guard now >= nextProbe, !probeInFlight, let view = webView else { return }
        nextProbe = now + 15
        probeInFlight = true
        view.evaluateJavaScript("""
            (() => {
              const data = document.body?.dataset;
              const canvas = document.querySelector('#simulation');
              return { clock: data?.physicalClock, mode: data?.selectedMode, frame: data?.frameNow,
                       width: canvas?.width, height: canvas?.height, ready: data?.playbackReady };
            })();
            """) { [weak self, weak view] result, error in
            guard let self, let view, self.webView === view else { return }
            self.probeInFlight = false
            if let frame = result as? [String: Any], frame["ready"] as? String == "true" {
                let clock = frame["clock"] as? String ?? "?"
                let mode = frame["mode"] as? String ?? "?"
                let stamp = frame["frame"] as? String ?? "?"
                let width = frame["width"] as? Int ?? 0
                let height = frame["height"] as? Int ?? 0
                self.logger.notice("frame clock=\(clock, privacy: .public) mode=\(mode, privacy: .public) stamp=\(stamp, privacy: .public) canvas=\(width, privacy: .public)x\(height, privacy: .public)")
            } else if let error {
                self.logger.error("frame probe failed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    public override func stopAnimation() {
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "playback")
        webView?.navigationDelegate = nil
        webView?.stopLoading()
        webView?.removeFromSuperview()
        webView = nil
        probeInFlight = false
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
