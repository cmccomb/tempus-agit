import Cocoa
import QuartzCore
import WebKit

final class TempusAgitWindow: NSWindow {
    var allowsOffscreenPlacement = false

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }

    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        allowsOffscreenPlacement ? frameRect : super.constrainFrameRect(frameRect, to: screen)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private var window: TempusAgitWindow?
    private var webView: WKWebView?
    private var keyMonitor: Any?
    private var presenterPowerActivity: NSObjectProtocol?
    private var frameBuffer: LatestFrameBuffer<DisplayFrameTick>?
    private var stopDisplayLink: (() -> Void)?
    private var usesNativeDisplayLink = false
    private var nativeFullscreen = true
    private var windowedFrame: NSRect?
    private var presenterMode: Bool {
        Bundle.main.object(forInfoDictionaryKey: "TempusPresenterMode") as? Bool == true
    }
    private var backgroundPresenterMode: Bool {
        presenterMode && Bundle.main.object(forInfoDictionaryKey: "TempusPresenterBackground") as? Bool == true
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let screen = NSScreen.main,
              let resources = Bundle.main.resourceURL else {
            NSApp.terminate(nil)
            return
        }

        nativeFullscreen = !presenterMode
        if #available(macOS 14.0, *) {
            usesNativeDisplayLink = screen.maximumFramesPerSecond > 0
        }
        if presenterMode {
            presenterPowerActivity = ProcessInfo.processInfo.beginActivity(
                options: [.idleDisplaySleepDisabled, .idleSystemSleepDisabled],
                reason: "Keep the Solstice presenter available for capture"
            )
        }
        NSApp.setActivationPolicy(presenterMode ? .regular : .accessory)
        NSApp.presentationOptions = presenterMode ? [] : [.autoHideDock, .autoHideMenuBar]
        installMainMenu()

        let configuration = WKWebViewConfiguration()
        configuration.preferences.setValue(true, forKey: "developerExtrasEnabled")
        if #available(macOS 14.0, *), presenterMode {
            configuration.preferences.inactiveSchedulingPolicy = .none
        }
        configuration.userContentController.add(self, name: "playback")
        configuration.userContentController.add(self, name: "diagnostics")
        configuration.userContentController.add(self, name: "fullscreen")
        configuration.userContentController.addUserScript(WKUserScript(
            source: """
            window.__tempusNativeFullscreen = \(nativeFullscreen ? "true" : "false");
            window.__tempusNativeDisplayLink = \(usesNativeDisplayLink ? "true" : "false");
            window.addEventListener('error', (event) => {
              window.webkit.messageHandlers.diagnostics.postMessage({
                status: 'javascript-error',
                message: event.message || 'A script resource failed to load.',
                sourceURL: event.filename || event.target?.src || '',
                line: event.lineno || 0,
                column: event.colno || 0
              });
            }, true);
            window.addEventListener('unhandledrejection', (event) => {
              window.webkit.messageHandlers.diagnostics.postMessage({
                status: 'unhandled-rejection',
                message: String(event.reason || 'Unknown rejected promise')
              });
            });
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
        let webView = WKWebView(frame: screen.frame, configuration: configuration)
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        self.webView = webView

        let presenterFrame = backgroundPresenterMode
            ? NSRect(
                x: screen.frame.maxX - 1,
                y: screen.frame.maxY - 1,
                width: screen.frame.width,
                height: screen.frame.height
            )
            : screen.frame
        let appWindow = TempusAgitWindow(
            contentRect: presenterFrame,
            styleMask: [.borderless],
            backing: .buffered,
            defer: false,
            screen: screen
        )
        appWindow.backgroundColor = NSColor(red: 8 / 255, green: 11 / 255, blue: 14 / 255, alpha: 1)
        appWindow.title = "Tempus Agit"
        appWindow.contentView = webView
        appWindow.allowsOffscreenPlacement = backgroundPresenterMode
        if backgroundPresenterMode {
            appWindow.setFrame(presenterFrame, display: true)
        }
        appWindow.level = presenterMode ? .normal : .screenSaver
        appWindow.collectionBehavior = backgroundPresenterMode
            ? [.canJoinAllSpaces, .stationary, .ignoresCycle]
            : (presenterMode ? [.managed] : [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary])
        appWindow.ignoresMouseEvents = backgroundPresenterMode
        appWindow.hasShadow = false
        appWindow.isOpaque = true
        appWindow.isReleasedWhenClosed = false
        appWindow.delegate = self
        if backgroundPresenterMode {
            // Leave a one-point intersection under the menu bar so WindowServer
            // keeps the full backing surface capture-visible without occupying
            // the user's working desktop.
            appWindow.orderFrontRegardless()
        } else {
            appWindow.makeKeyAndOrderFront(nil)
        }
        window = appWindow

        let webRoot = resources.appendingPathComponent("web", isDirectory: true)
        let index = webRoot.appendingPathComponent("index.html")
        writePlaybackReceipt([
            "status": "loading-document",
            "source": "native-lifecycle"
        ])
        let loadDocument: () -> Void = {
            _ = webView.loadFileURL(index, allowingReadAccessTo: webRoot)
        }
        if presenterMode {
            // Solstice can keep the presenter process alive across app-bundle
            // replacements. Clear only cached web resources before loading so
            // the dedicated presenter cannot reuse JavaScript from a prior
            // build while retaining its local settings.
            let cacheTypes: Set<String> = [
                WKWebsiteDataTypeDiskCache,
                WKWebsiteDataTypeMemoryCache,
                WKWebsiteDataTypeOfflineWebApplicationCache
            ]
            configuration.websiteDataStore.removeData(
                ofTypes: cacheTypes,
                modifiedSince: .distantPast,
                completionHandler: loadDocument
            )
        } else {
            loadDocument()
        }

        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            if event.keyCode == 53 || (event.modifierFlags.contains(.command) && event.charactersIgnoringModifiers == "q") {
                NSApp.terminate(nil)
                return nil
            }
            return event
        }

        if !backgroundPresenterMode {
            NSApp.activate(ignoringOtherApps: true)
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let keyMonitor { NSEvent.removeMonitor(keyMonitor) }
        stopDisplayLink?()
        stopDisplayLink = nil
        frameBuffer?.cancel()
        frameBuffer = nil
        if let presenterPowerActivity {
            ProcessInfo.processInfo.endActivity(presenterPowerActivity)
        }
        NSCursor.unhide()
    }

    private func installMainMenu() {
        let mainMenu = NSMenu(title: "Main Menu")
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu(title: "Tempus Agit")

        let aboutItem = NSMenuItem(
            title: "About Tempus Agit",
            action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
            keyEquivalent: ""
        )
        aboutItem.target = NSApp
        appMenu.addItem(aboutItem)
        appMenu.addItem(.separator())

        let settingsItem = NSMenuItem(
            title: "Settings…",
            action: #selector(openSettings(_:)),
            keyEquivalent: ","
        )
        settingsItem.target = self
        appMenu.addItem(settingsItem)
        appMenu.addItem(.separator())

        let quitItem = NSMenuItem(
            title: "Quit Tempus Agit",
            action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q"
        )
        quitItem.target = NSApp
        appMenu.addItem(quitItem)
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)
        NSApp.mainMenu = mainMenu
    }

    @objc private func openSettings(_ sender: Any?) {
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        webView?.evaluateJavaScript("window.__tempusOpenSettings?.()")
    }

    private func publishFullscreen() {
        let fullscreen = nativeFullscreen || window?.styleMask.contains(.fullScreen) == true
        webView?.evaluateJavaScript("window.__tempusSetNativeFullscreen?.(\(fullscreen))")
    }

    private func setFullscreen(_ fullscreen: Bool) {
        guard let window else { return }
        if window.styleMask.contains(.fullScreen) {
            if !fullscreen { window.toggleFullScreen(nil) }
            return
        }
        guard fullscreen != nativeFullscreen, let screen = window.screen ?? NSScreen.main else { return }
        if fullscreen {
            NSApp.setActivationPolicy(.accessory)
            windowedFrame = window.frame
            NSApp.presentationOptions = [.autoHideDock, .autoHideMenuBar]
            window.styleMask = [.borderless]
            window.level = .screenSaver
            window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
            window.setFrame(screen.frame, display: true)
        } else {
            NSApp.setActivationPolicy(.regular)
            NSApp.presentationOptions = []
            window.level = .normal
            window.collectionBehavior = [.managed]
            window.styleMask = [.borderless]
            window.setFrame(screen.frame, display: true)
        }
        nativeFullscreen = fullscreen
        publishFullscreen()
    }

    func windowDidEnterFullScreen(_ notification: Notification) { publishFullscreen() }
    func windowDidExitFullScreen(_ notification: Notification) { publishFullscreen() }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        publishFullscreen()
        if #available(macOS 14.0, *) {
            startDisplayLink(for: webView)
        }
        writePlaybackReceipt([
            "status": "document-loaded",
            "source": "native-lifecycle"
        ])
        verifyPlayback(in: webView, attemptsRemaining: 20)
    }

    @available(macOS 14.0, *)
    private func startDisplayLink(for webView: WKWebView) {
        guard usesNativeDisplayLink, frameBuffer == nil,
              let screen = window?.screen ?? NSScreen.main,
              screen.maximumFramesPerSecond > 0 else { return }
        frameBuffer = LatestFrameBuffer { [weak self, weak webView] tick, completion in
            guard let self, let webView, self.webView === webView else {
                completion()
                return
            }
            let timestamp = tick.timestamp * 1_000
            webView.evaluateJavaScript("window.__tempusAdvanceNativeFrame?.(\(timestamp))") { _, error in
                if let error {
                    self.writePlaybackReceipt([
                        "status": "display-frame-failed",
                        "error": error.localizedDescription,
                        "source": "native-display-link"
                    ])
                }
                completion()
            }
        }
        let refreshRate = Float(screen.maximumFramesPerSecond)
        let link = screen.displayLink(target: self, selector: #selector(displayTick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(
            minimum: refreshRate, maximum: refreshRate, preferred: refreshRate)
        link.add(to: .main, forMode: .common)
        stopDisplayLink = { link.invalidate() }
    }

    @available(macOS 14.0, *)
    @objc private func displayTick(_ link: CADisplayLink) {
        frameBuffer?.submit(DisplayFrameTick(timestamp: link.targetTimestamp, source: "display"))
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        writePlaybackReceipt([
            "status": "navigation-failed",
            "error": error.localizedDescription,
            "source": "native-lifecycle"
        ])
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        writePlaybackReceipt([
            "status": "provisional-navigation-failed",
            "error": error.localizedDescription,
            "source": "native-lifecycle"
        ])
    }

    private func verifyPlayback(in webView: WKWebView, attemptsRemaining: Int) {
        let probe = """
        (() => {
          const canvas = document.querySelector('#simulation');
          return {
            ready: document.body?.dataset.playbackReady === 'true',
            clock: document.body?.dataset.physicalClock || '',
            frameNow: Number(document.body?.dataset.frameNow || 0),
            mode: document.querySelector('#mode-name')?.textContent || '',
            coreType: typeof window.ChronoCore,
            simulationsType: typeof window.ChronoSimulations,
            captureType: typeof window.__chronoCaptureFrame,
            settingsBridgeType: typeof window.__tempusOpenSettings,
            documentState: document.readyState,
            width: canvas?.width || 0,
            height: canvas?.height || 0
          };
        })()
        """
        webView.evaluateJavaScript(probe) { [weak self, weak webView] result, error in
            guard let self else { return }
            if let state = result as? [String: Any], state["ready"] as? Bool == true {
                var receipt = state
                receipt.removeValue(forKey: "ready")
                receipt["settingsMenuInstalled"] = self.settingsMenuInstalled
                receipt["source"] = "native-render-probe"
                self.writePlaybackReceipt(receipt)
                return
            }
            guard attemptsRemaining > 1, let webView else {
                var receipt = (result as? [String: Any]) ?? [:]
                receipt["status"] = "render-timeout"
                receipt["error"] = error?.localizedDescription ?? "The document did not report rendered frames."
                receipt["source"] = "native-render-probe"
                self.writePlaybackReceipt(receipt)
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                self.verifyPlayback(in: webView, attemptsRemaining: attemptsRemaining - 1)
            }
        }
    }

    private var settingsMenuInstalled: Bool {
        NSApp.mainMenu?.items
            .compactMap { $0.submenu }
            .flatMap { $0.items }
            .contains { item in
                item.action == #selector(openSettings(_:)) && item.keyEquivalent == ","
            } ?? false
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "fullscreen", message.frameInfo.isMainFrame, let fullscreen = message.body as? Bool {
            setFullscreen(fullscreen)
            return
        }
        guard var receipt = message.body as? [String: Any] else { return }
        if message.name == "playback" {
            receipt["source"] = "javascript-bridge"
            writePlaybackReceipt(receipt)
        } else if message.name == "diagnostics" {
            receipt["source"] = "javascript-diagnostics"
            writePlaybackReceipt(receipt)
        }
    }

    private func writePlaybackReceipt(_ receiptValue: [String: Any]) {
        var receipt = receiptValue
        receipt["version"] = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown"
        receipt["timestamp"] = ISO8601DateFormatter().string(from: Date())
        receipt["pid"] = ProcessInfo.processInfo.processIdentifier
        receipt["bundleIdentifier"] = Bundle.main.bundleIdentifier ?? "com.mccomb.tempusagit"
        guard JSONSerialization.isValidJSONObject(receipt),
              let data = try? JSONSerialization.data(withJSONObject: receipt, options: [.prettyPrinted, .sortedKeys]) else { return }
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Tempus Agit", isDirectory: true)
        try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
        try? data.write(to: support.appendingPathComponent("playback.json"), options: .atomic)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }
}

@main
struct TempusAgitApplication {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        let presenter = Bundle.main.object(forInfoDictionaryKey: "TempusPresenterMode") as? Bool == true
        app.setActivationPolicy(presenter ? .regular : .accessory)
        app.delegate = delegate
        app.run()
    }
}
